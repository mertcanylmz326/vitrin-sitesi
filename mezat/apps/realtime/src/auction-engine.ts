import { AuctionStatus, NotificationType, Prisma, Role, UserStatus } from '@prisma/client';
import Decimal from 'decimal.js';
import { config } from './config';
import { BidError } from './errors';
import type { BidView } from './events';
import { dbNow, lockAuction, prisma } from './infra';
import { resolveBidding } from './proxy';
import { type AuctionSnapshot, buildSnapshot } from './snapshot';
import { maskName, money, parseMoney, toDec } from './util';

type Tx = Prisma.TransactionClient;

export interface PlaceBidInput {
  auctionId: string;
  userId: string;
  amount: string;
  maxAmount?: string;
  idempotencyKey: string;
  confirmHighAmount?: boolean;
  ip?: string;
  userAgent?: string;
}

export interface PlaceBidResult {
  kind: 'BID_PLACED' | 'MAX_UPDATED' | 'REPLAY';
  snapshot: AuctionSnapshot;
  newBids: BidView[];
  /** Liderliği kaybeden önceki lider (kendisine anlık bildirim gider). */
  outbidUserId: string | null;
  extended: boolean;
  youAreLeading: boolean;
}

async function namesOf(tx: Tx, ids: (string | null | undefined)[]) {
  const uniq = [...new Set(ids.filter((x): x is string => !!x))];
  if (uniq.length === 0) return new Map<string, string | null>();
  const rows = await tx.user.findMany({ where: { id: { in: uniq } }, select: { id: true, name: true } });
  return new Map(rows.map((r) => [r.id, r.name]));
}

const tagOf = (names: Map<string, string | null>, id: string | null) =>
  id ? maskName(names.get(id), id) : null;

/**
 * TEKLİF VERME - tüm kurallar tek transaction içinde, mezat satırı kilitliyken işlenir.
 *
 * Eşzamanlılık garantileri:
 *  1. SELECT ... FOR UPDATE  -> aynı mezata gelen teklifler sırayla işlenir.
 *  2. Bitiş kararı DB saatiyle (clock_timestamp) kilit alındıktan sonra verilir.
 *  3. Auction.version + updateMany(where version) -> kilit atlanırsa bile çakışma yazılmaz.
 *  4. Bid @@unique([auctionId, sequence]) -> sıra numarası çakışamaz.
 *  5. Bid @@unique([auctionId, idempotencyKey]) -> tekrar gönderim ikinci teklif üretmez.
 */
export async function placeBid(input: PlaceBidInput): Promise<PlaceBidResult> {
  const amount = parseMoney(input.amount, 'amount');
  const requestedMax = input.maxAmount !== undefined ? parseMoney(input.maxAmount, 'maxAmount') : null;
  if (requestedMax && requestedMax.lt(amount)) {
    throw new BidError('INVALID_AMOUNT', 'Maksimum teklif, teklif tutarından düşük olamaz.');
  }
  const bidderMax = requestedMax ?? amount;
  // Anahtar kullanıcıya bağlanır: başka birinin anahtarıyla çakışma / bilgi sızıntısı olmaz.
  const baseKey = `${input.userId}:${input.idempotencyKey}`;

  const result = await prisma.$transaction(
    async (tx): Promise<PlaceBidResult & { priorLeaderId: string | null; priceForNotice: string }> => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;
      await lockAuction(tx, input.auctionId);
      const now = await dbNow(tx);

      const auction = await tx.auction.findUnique({
        where: { id: input.auctionId },
        include: { seller: { select: { userId: true } } },
      });
      if (!auction) throw new BidError('AUCTION_NOT_FOUND', 'Mezat bulunamadı.');

      const startingPrice = toDec(auction.startingPrice);
      const increment = toDec(auction.minIncrement);
      const currentPrice = toDec(auction.currentPrice);
      const snap = (
        over: Partial<{ status: AuctionStatus; currentPrice: Decimal; bidCount: number; endsAt: Date; extensionCount: number }>,
        leaderId: string | null,
        names: Map<string, string | null>,
      ) =>
        buildSnapshot({
          id: auction.id,
          status: over.status ?? auction.status,
          startingPrice,
          minIncrement: increment,
          currentPrice: over.currentPrice ?? currentPrice,
          bidCount: over.bidCount ?? auction.bidCount,
          endsAt: over.endsAt ?? auction.endsAt,
          extensionCount: over.extensionCount ?? auction.extensionCount,
          leaderTag: tagOf(names, leaderId),
          now,
        });

      // 1) İdempotent tekrar: aynı anahtar daha önce işlendiyse mevcut durumu döndür.
      const dup = await tx.bid.findUnique({
        where: { auctionId_idempotencyKey: { auctionId: auction.id, idempotencyKey: baseKey } },
        select: { id: true },
      });
      if (dup) {
        const names = await namesOf(tx, [auction.highestBidderId]);
        return {
          kind: 'REPLAY',
          snapshot: snap({}, auction.highestBidderId, names),
          newBids: [],
          outbidUserId: null,
          extended: false,
          youAreLeading: auction.highestBidderId === input.userId,
          priorLeaderId: null,
          priceForNotice: money(currentPrice),
        };
      }

      // 2) Mezat durumu ve zaman (DB saati)
      if (auction.status !== AuctionStatus.LIVE || auction.startsAt > now) {
        throw new BidError('AUCTION_NOT_LIVE', 'Bu mezat şu anda teklife açık değil.');
      }
      if (now >= auction.endsAt) {
        throw new BidError('AUCTION_ENDED', 'Mezat sona erdi.');
      }

      // 3) Teklif veren uygunluğu
      const user = await tx.user.findUnique({
        where: { id: input.userId },
        select: {
          id: true, name: true, role: true, status: true, deletedAt: true,
          emailVerified: true, phoneVerifiedAt: true, bidBannedUntil: true,
        },
      });
      if (!user || user.deletedAt || user.status !== UserStatus.ACTIVE || user.role === Role.ADMIN) {
        throw new BidError('USER_NOT_ALLOWED', 'Hesabınızla teklif veremezsiniz.');
      }
      if (user.bidBannedUntil && user.bidBannedUntil > now) {
        throw new BidError('BIDDING_BANNED', 'Ödenmeyen mezatlar nedeniyle teklif vermeniz geçici olarak kısıtlandı.', {
          until: user.bidBannedUntil.toISOString(),
        });
      }
      if (config.REQUIRE_VERIFIED_BIDDERS && (!user.emailVerified || !user.phoneVerifiedAt)) {
        throw new BidError('VERIFICATION_REQUIRED', 'Teklif vermek için e-posta ve telefon doğrulaması gerekli.');
      }
      if (auction.seller.userId === user.id) {
        throw new BidError('OWN_AUCTION', 'Kendi mezatınıza teklif veremezsiniz.');
      }

      // 4) Mevcut lider ve gizli tavanı
      const leaderId = auction.highestBidderId;
      let leader: { userId: string; max: Decimal } | null = null;
      if (leaderId) {
        const lp = await tx.proxyBid.findUnique({
          where: { auctionId_bidderId: { auctionId: auction.id, bidderId: leaderId } },
        });
        const lpMax = lp?.isActive ? toDec(lp.maxAmount) : currentPrice;
        leader = { userId: leaderId, max: Decimal.max(lpMax, currentPrice) };
      }

      // 5) Lider kendi tavanını yükseltiyor mu? (fiyat değişmez, yeni teklif yazılmaz)
      if (leader && leader.userId === user.id) {
        if (requestedMax && requestedMax.gt(leader.max)) {
          await tx.proxyBid.upsert({
            where: { auctionId_bidderId: { auctionId: auction.id, bidderId: user.id } },
            create: { auctionId: auction.id, bidderId: user.id, maxAmount: requestedMax.toFixed(2), isActive: true },
            update: { maxAmount: requestedMax.toFixed(2), isActive: true },
          });
          const names = await namesOf(tx, [user.id]);
          return {
            kind: 'MAX_UPDATED',
            snapshot: snap({}, user.id, names),
            newBids: [],
            outbidUserId: null,
            extended: false,
            youAreLeading: true,
            priorLeaderId: null,
            priceForNotice: money(currentPrice),
          };
        }
        throw new BidError('ALREADY_HIGHEST', 'En yüksek teklif zaten sizde.', { currentPrice: money(currentPrice) });
      }

      // 6) Tutar kuralları
      const minNext = auction.bidCount === 0 ? startingPrice : currentPrice.plus(increment);
      if (amount.lt(minNext)) {
        throw new BidError('BID_TOO_LOW', `Minimum teklif ${money(minNext)} TL.`, { minNextBid: money(minNext) });
      }
      const ref = Decimal.max(startingPrice, currentPrice);
      if (!input.confirmHighAmount && amount.gt(ref.times(config.FAT_FINGER_MULTIPLIER))) {
        throw new BidError('AMOUNT_UNUSUALLY_HIGH', 'Tutar mevcut fiyatın çok üzerinde. Lütfen onaylayın.', {
          amount: money(amount),
        });
      }

      // 7) Teklif sonucunu hesapla (proxy dahil)
      const plan = resolveBidding({
        increment,
        leader,
        bidder: { userId: user.id, amount, max: bidderMax },
      });

      // 8) Anti-sniping: son N saniyede gelen teklif bitişi +M saniye uzatır
      const remainingMs = auction.endsAt.getTime() - now.getTime();
      const canExtend = auction.maxExtensions === null || auction.extensionCount < auction.maxExtensions;
      const extended = canExtend && remainingMs <= auction.antiSnipingWindowSec * 1000;
      const newEndsAt = extended
        ? new Date(auction.endsAt.getTime() + auction.antiSnipingExtendSec * 1000)
        : auction.endsAt;

      // 9) Teklifleri sırayla yaz
      let seq = auction.bidSequence;
      const created: Prisma.BidGetPayload<object>[] = [];
      for (const [idx, b] of plan.bids.entries()) {
        seq += 1;
        const isActor = idx === 0;
        created.push(
          await tx.bid.create({
            data: {
              auctionId: auction.id,
              bidderId: b.userId,
              amount: b.amount.toFixed(2),
              type: b.type,
              sequence: seq,
              idempotencyKey: isActor ? baseKey : `${baseKey}#${seq}`,
              causedExtension: isActor && extended,
              newEndsAt: isActor && extended ? newEndsAt : null,
              ipAddress: isActor ? input.ip : undefined,
              userAgent: isActor ? input.userAgent?.slice(0, 255) : undefined,
            },
          }),
        );
      }
      const last = created[created.length - 1]!;

      // 10) Mezat durumu: optimistic lock ile (kilit zaten var; ikinci savunma hattı)
      const upd = await tx.auction.updateMany({
        where: { id: auction.id, version: auction.version },
        data: {
          currentPrice: plan.finalPrice.toFixed(2),
          highestBidId: last.id,
          highestBidderId: plan.winnerId,
          bidCount: { increment: created.length },
          bidSequence: seq,
          version: { increment: 1 },
          endsAt: newEndsAt,
          extensionCount: { increment: extended ? 1 : 0 },
        },
      });
      if (upd.count !== 1) throw new BidError('CONFLICT', 'Teklif çakıştı, lütfen tekrar deneyin.');

      // 11) Proxy durumları: kazananın tavanı (varsa) aktif kalır, kaybedenin tükenir
      const hasHeadroom = plan.winnerMax.gt(plan.finalPrice);
      await tx.proxyBid.upsert({
        where: { auctionId_bidderId: { auctionId: auction.id, bidderId: plan.winnerId } },
        create: { auctionId: auction.id, bidderId: plan.winnerId, maxAmount: plan.winnerMax.toFixed(2), isActive: hasHeadroom },
        update: { maxAmount: plan.winnerMax.toFixed(2), isActive: hasHeadroom },
      });
      if (plan.loserId) {
        await tx.proxyBid.updateMany({
          where: { auctionId: auction.id, bidderId: plan.loserId },
          data: { isActive: false },
        });
      }

      const names = await namesOf(tx, [...created.map((c) => c.bidderId), plan.winnerId]);
      const views: BidView[] = created.map((c) => ({
        id: c.id,
        sequence: c.sequence,
        amount: money(toDec(c.amount)),
        type: c.type,
        bidderTag: maskName(names.get(c.bidderId), c.bidderId),
        createdAt: c.createdAt.toISOString(),
      }));

      return {
        kind: 'BID_PLACED',
        snapshot: snap(
          {
            currentPrice: plan.finalPrice,
            bidCount: auction.bidCount + created.length,
            endsAt: newEndsAt,
            extensionCount: auction.extensionCount + (extended ? 1 : 0),
          },
          plan.winnerId,
          names,
        ),
        newBids: views,
        outbidUserId: leader && plan.winnerId !== leader.userId ? leader.userId : null,
        extended,
        youAreLeading: plan.winnerId === user.id,
        priorLeaderId: leader?.userId ?? null,
        priceForNotice: money(plan.finalPrice),
      };
    },
    { maxWait: 4000, timeout: 8000 },
  );

  // Commit sonrası yan etki: "geçildiniz" kaydı (e-posta/SMS gönderimi Adım 3 worker'ında).
  if (result.outbidUserId) {
    void prisma.notification
      .create({
        data: {
          userId: result.outbidUserId,
          type: NotificationType.OUTBID,
          title: 'Teklifiniz geçildi',
          body: `Mezatta güncel fiyat ${result.priceForNotice} TL oldu.`,
          data: { auctionId: input.auctionId, price: result.priceForNotice },
        },
      })
      .catch((e) => console.error('outbid notification failed', e));
  }

  const { priorLeaderId: _p, priceForNotice: _n, ...publicResult } = result;
  return publicResult;
}

/** Odaya katılan istemciye verilecek ilk durum (anlık görüntü + son 50 teklif). */
export async function getJoinState(auctionId: string, userId?: string) {
  const auction = await prisma.auction.findUnique({ where: { id: auctionId } });
  if (!auction || auction.status === AuctionStatus.DRAFT || auction.status === AuctionStatus.CANCELLED) {
    throw new BidError('AUCTION_NOT_FOUND', 'Mezat bulunamadı.');
  }
  const [bids, proxy, nowRow] = await Promise.all([
    prisma.bid.findMany({
      where: { auctionId },
      orderBy: { sequence: 'desc' },
      take: 50,
      include: { bidder: { select: { id: true, name: true } } },
    }),
    userId
      ? prisma.proxyBid.findUnique({ where: { auctionId_bidderId: { auctionId, bidderId: userId } } })
      : null,
    prisma.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`,
  ]);
  const now = nowRow[0]!.now;
  const leader = auction.highestBidderId
    ? await prisma.user.findUnique({ where: { id: auction.highestBidderId }, select: { id: true, name: true } })
    : null;

  return {
    snapshot: buildSnapshot({
      id: auction.id,
      status: auction.status,
      startingPrice: toDec(auction.startingPrice),
      minIncrement: toDec(auction.minIncrement),
      currentPrice: toDec(auction.currentPrice),
      bidCount: auction.bidCount,
      endsAt: auction.endsAt,
      extensionCount: auction.extensionCount,
      leaderTag: leader ? maskName(leader.name, leader.id) : null,
      now,
    }),
    startsAt: auction.startsAt.toISOString(),
    recentBids: bids.map<BidView>((b) => ({
      id: b.id,
      sequence: b.sequence,
      amount: money(toDec(b.amount)),
      type: b.type,
      bidderTag: maskName(b.bidder.name, b.bidder.id),
      createdAt: b.createdAt.toISOString(),
    })),
    me: userId
      ? {
          isLeader: auction.highestBidderId === userId,
          proxyMax: proxy?.isActive ? money(toDec(proxy.maxAmount)) : null,
        }
      : null,
  };
}
