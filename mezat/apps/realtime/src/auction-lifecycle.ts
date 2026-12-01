import { AuctionStatus, NotificationType, OrderStatus, ProductStatus, SellerStatus } from '@prisma/client';
import { config } from './config';
import { dbNow, lockAuction, prisma } from './infra';
import { type AuctionSnapshot, buildSnapshot } from './snapshot';
import { maskName, money, toDec } from './util';

export type StartOutcome =
  | { kind: 'NOT_SCHEDULED' }
  | { kind: 'TOO_EARLY'; startsAt: Date }
  | { kind: 'CANCELLED' }
  | { kind: 'STARTED'; snapshot: AuctionSnapshot; endsAt: Date };

export type CloseOutcome =
  | { kind: 'NOT_LIVE' }
  | { kind: 'TOO_EARLY'; endsAt: Date }
  | { kind: 'SOLD'; snapshot: AuctionSnapshot; winnerId: string; finalPrice: string; paymentDueAt: Date }
  | { kind: 'UNSOLD'; snapshot: AuctionSnapshot; reason: 'NO_BIDS' | 'RESERVE_NOT_MET' };

/** SCHEDULED -> LIVE. Ürün/satıcı hâlâ geçerli değilse mezat iptal edilir. */
export async function startAuction(auctionId: string): Promise<StartOutcome> {
  return prisma.$transaction(async (tx): Promise<StartOutcome> => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;
    await lockAuction(tx, auctionId);
    const now = await dbNow(tx);
    const a = await tx.auction.findUnique({
      where: { id: auctionId },
      include: {
        product: { select: { status: true, deletedAt: true, title: true } },
        seller: { select: { status: true, userId: true } },
      },
    });
    if (!a || a.status !== AuctionStatus.SCHEDULED) return { kind: 'NOT_SCHEDULED' };
    if (a.startsAt > now) return { kind: 'TOO_EARLY', startsAt: a.startsAt };

    const valid =
      !a.product.deletedAt &&
      (a.product.status === ProductStatus.APPROVED || a.product.status === ProductStatus.ACTIVE) &&
      a.seller.status === SellerStatus.APPROVED;

    if (!valid) {
      await tx.auction.update({
        where: { id: a.id },
        data: { status: AuctionStatus.CANCELLED, closedAt: now, version: { increment: 1 } },
      });
      await tx.notification.create({
        data: {
          userId: a.seller.userId,
          type: NotificationType.PRODUCT_REVIEW_RESULT,
          title: 'Mezat başlatılamadı',
          body: `"${a.product.title}" mezatı ürün veya mağaza durumu nedeniyle iptal edildi.`,
          data: { auctionId: a.id },
        },
      });
      return { kind: 'CANCELLED' };
    }

    const updated = await tx.auction.update({
      where: { id: a.id },
      data: { status: AuctionStatus.LIVE, version: { increment: 1 } },
    });
    await tx.product.update({ where: { id: a.productId }, data: { status: ProductStatus.ACTIVE } });

    return {
      kind: 'STARTED',
      endsAt: updated.endsAt,
      snapshot: buildSnapshot({
        id: a.id,
        status: AuctionStatus.LIVE,
        startingPrice: toDec(a.startingPrice),
        minIncrement: toDec(a.minIncrement),
        currentPrice: toDec(a.currentPrice),
        bidCount: 0,
        endsAt: updated.endsAt,
        extensionCount: 0,
        leaderTag: null,
        now,
      }),
    };
  });
}

/**
 * LIVE -> ENDED_PENDING_PAYMENT | UNSOLD.
 * Bitiş, teklifle AYNI kilit altında kararlaştırılır: anti-sniping ile uzayan mezat
 * erken kapanmaz (TOO_EARLY), kapanışla yarışan geç teklif ya kabul edilir ya reddedilir.
 */
export async function closeAuction(auctionId: string): Promise<CloseOutcome> {
  return prisma.$transaction(async (tx): Promise<CloseOutcome> => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;
    await lockAuction(tx, auctionId);
    const now = await dbNow(tx);
    const a = await tx.auction.findUnique({
      where: { id: auctionId },
      include: {
        seller: { select: { userId: true } },
        product: { select: { title: true } },
      },
    });
    if (!a || a.status !== AuctionStatus.LIVE) return { kind: 'NOT_LIVE' };
    if (a.endsAt > now) return { kind: 'TOO_EARLY', endsAt: a.endsAt };

    const price = toDec(a.currentPrice);
    const base = {
      id: a.id,
      startingPrice: toDec(a.startingPrice),
      minIncrement: toDec(a.minIncrement),
      currentPrice: price,
      bidCount: a.bidCount,
      endsAt: a.endsAt,
      extensionCount: a.extensionCount,
      now,
    };

    // Kalan tüm proxy'ler artık geçersiz
    await tx.proxyBid.updateMany({ where: { auctionId: a.id, isActive: true }, data: { isActive: false } });

    const hasWinner = !!a.highestBidderId && a.bidCount > 0;
    const reserveMet = !a.reservePrice || price.gte(toDec(a.reservePrice));

    if (hasWinner && reserveMet) {
      const winnerId = a.highestBidderId!;
      const paymentDueAt = new Date(now.getTime() + a.paymentWindowHours * 3600_000);
      await tx.auction.update({
        where: { id: a.id },
        data: {
          status: AuctionStatus.ENDED_PENDING_PAYMENT,
          winnerId,
          finalPrice: price.toFixed(2),
          closedAt: now,
          paymentDueAt,
          version: { increment: 1 },
        },
      });
      const winner = await tx.user.findUnique({ where: { id: winnerId }, select: { id: true, name: true } });
      await tx.notification.createMany({
        data: [
          {
            userId: winnerId,
            type: NotificationType.AUCTION_WON,
            title: 'Mezatı kazandınız!',
            body: `"${a.product.title}" için ${money(price)} TL. Ödeme süresi: ${a.paymentWindowHours} saat.`,
            data: { auctionId: a.id, paymentDueAt: paymentDueAt.toISOString() },
          },
          {
            userId: a.seller.userId,
            type: NotificationType.ORDER_UPDATE,
            title: 'Mezatınız satıldı',
            body: `"${a.product.title}" ${money(price)} TL'ye satıldı; alıcı ödemesi bekleniyor.`,
            data: { auctionId: a.id },
          },
        ],
      });
      return {
        kind: 'SOLD',
        winnerId,
        finalPrice: money(price),
        paymentDueAt,
        snapshot: buildSnapshot({
          ...base,
          status: AuctionStatus.ENDED_PENDING_PAYMENT,
          leaderTag: winner ? maskName(winner.name, winner.id) : null,
        }),
      };
    }

    await tx.auction.update({
      where: { id: a.id },
      data: { status: AuctionStatus.UNSOLD, closedAt: now, version: { increment: 1 } },
    });
    await tx.notification.create({
      data: {
        userId: a.seller.userId,
        type: NotificationType.ORDER_UPDATE,
        title: 'Mezat satışla sonuçlanmadı',
        body: hasWinner
          ? `"${a.product.title}" için rezerv fiyata ulaşılamadı.`
          : `"${a.product.title}" için teklif gelmedi.`,
        data: { auctionId: a.id },
      },
    });
    return {
      kind: 'UNSOLD',
      reason: hasWinner ? 'RESERVE_NOT_MET' : 'NO_BIDS',
      snapshot: buildSnapshot({ ...base, status: AuctionStatus.UNSOLD, leaderTag: null }),
    };
  });
}

/**
 * Süresinde ödenmeyen mezatlar: PAYMENT_DEFAULTED, sipariş iptali, temerrüt sayacı,
 * eşik aşılırsa teklif yasağı. Devam eden bir ödeme (3DS) varsa o tur atlanır.
 */
export async function defaultOverduePayments(): Promise<string[]> {
  const candidates = await prisma.auction.findMany({
    where: { status: AuctionStatus.ENDED_PENDING_PAYMENT, paymentDueAt: { lt: new Date() } },
    select: { id: true },
    take: 50,
  });
  const defaulted: string[] = [];

  for (const c of candidates) {
    const done = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;
      await lockAuction(tx, c.id);
      const now = await dbNow(tx);
      const a = await tx.auction.findUnique({
        where: { id: c.id },
        include: {
          order: { select: { id: true, status: true, payments: { select: { status: true, createdAt: true } } } },
          seller: { select: { userId: true } },
          product: { select: { title: true } },
        },
      });
      if (!a || a.status !== AuctionStatus.ENDED_PENDING_PAYMENT || !a.paymentDueAt || a.paymentDueAt > now || !a.winnerId) {
        return false;
      }
      const o = a.order;
      if (o && o.status !== OrderStatus.AWAITING_PAYMENT && o.status !== OrderStatus.CANCELLED) return false; // ödenmiş
      const inFlight = o?.payments.some(
        (p) => (p.status === 'INITIATED' || p.status === 'PENDING_3DS') && now.getTime() - p.createdAt.getTime() < 15 * 60_000,
      );
      if (inFlight) return false;

      await tx.auction.update({
        where: { id: a.id },
        data: { status: AuctionStatus.PAYMENT_DEFAULTED, version: { increment: 1 } },
      });
      if (o && o.status === OrderStatus.AWAITING_PAYMENT) {
        await tx.order.update({
          where: { id: o.id },
          data: { status: OrderStatus.CANCELLED, cancelledAt: now, cancelReason: 'Mezat ödeme süresi doldu' },
        });
      }
      const u = await tx.user.update({
        where: { id: a.winnerId },
        data: { paymentDefaultCount: { increment: 1 } },
        select: { paymentDefaultCount: true },
      });
      const banned = u.paymentDefaultCount >= config.MAX_PAYMENT_DEFAULTS;
      if (banned) {
        await tx.user.update({
          where: { id: a.winnerId },
          data: { bidBannedUntil: new Date(now.getTime() + config.BID_BAN_DAYS * 86_400_000) },
        });
      }
      await tx.notification.createMany({
        data: [
          {
            userId: a.winnerId,
            type: NotificationType.SYSTEM,
            title: 'Mezat ödemesi yapılmadı',
            body: banned
              ? `Ödeme süresi doldu. Tekrarlanan ihlal nedeniyle ${config.BID_BAN_DAYS} gün teklif veremezsiniz.`
              : 'Ödeme süresi doldu, mezat iptal edildi. Tekrarında teklif yetkiniz kısıtlanır.',
            data: { auctionId: a.id },
          },
          {
            userId: a.seller.userId,
            type: NotificationType.ORDER_UPDATE,
            title: 'Alıcı ödeme yapmadı',
            body: `"${a.product.title}" için ödeme gelmedi; ürünü yeniden listeleyebilirsiniz.`,
            data: { auctionId: a.id },
          },
        ],
      });
      return true;
    });
    if (done) defaulted.push(c.id);
  }
  return defaulted;
}
