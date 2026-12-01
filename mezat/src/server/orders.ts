import { AuctionStatus, OrderSource, OrderStatus, Prisma, ProductStatus } from '@prisma/client';
import Decimal from 'decimal.js';
import { decrypt } from '@/lib/crypto';
import { prisma } from '@/lib/db';
import { randomSuffix } from '@/lib/utils';
import { computeBreakdown, D, resolveRule, type Breakdown } from './commission';
import { getSettings, type Settings } from './settings';

export class OrderError extends Error {}

type Tx = Prisma.TransactionClient;
export interface AddressIds { deliveryAddressId: string; billingAddressId: string }

// ---------------------------------------------------------------------------
// Adres snapshot'ları (sipariş sonrası adres değişse de sipariş değişmez)
// ---------------------------------------------------------------------------
async function loadAddressSnapshots(db: Tx | typeof prisma, userId: string, ids: AddressIds) {
  const [d, b, user] = await Promise.all([
    db.address.findFirst({ where: { id: ids.deliveryAddressId, userId, type: 'DELIVERY', deletedAt: null } }),
    db.address.findFirst({ where: { id: ids.billingAddressId, userId, type: 'BILLING', deletedAt: null } }),
    db.user.findUniqueOrThrow({ where: { id: userId }, select: { email: true } }),
  ]);
  if (!d) throw new OrderError('Teslimat adresi bulunamadı.');
  if (!b) throw new OrderError('Fatura adresi bulunamadı.');
  if (b.customerType === 'INDIVIDUAL' && !b.tcknEnc) throw new OrderError('Bireysel fatura için T.C. Kimlik No gerekli.');
  if (b.customerType === 'CORPORATE' && (!b.taxNumberEnc || !b.companyName || !b.taxOffice)) throw new OrderError('Kurumsal fatura için unvan, vergi dairesi ve vergi no gerekli.');
  if (!b.customerType) throw new OrderError('Fatura adresinde bireysel/kurumsal seçimi yapılmalı.');
  return {
    delivery: { fullName: d.fullName, phone: d.phone, city: d.city, district: d.district, neighborhood: d.neighborhood, addressLine: d.addressLine, postalCode: d.postalCode },
    billing: {
      customerType: b.customerType, fullName: b.fullName, companyName: b.companyName, tcknEnc: b.tcknEnc, taxNumberEnc: b.taxNumberEnc,
      taxOffice: b.taxOffice, isEInvoiceTaxpayer: b.isEInvoiceTaxpayer, phone: b.phone, email: user.email,
      city: b.city, district: b.district, addressLine: b.addressLine, postalCode: b.postalCode,
    },
  };
}

/** Fatura/ödeme sağlayıcı için kimlik no (şifreli snapshot'tan çözülür). */
export function billingIdentity(billing: { customerType: string; tcknEnc?: string | null; taxNumberEnc?: string | null }): string {
  if (billing.customerType === 'INDIVIDUAL' && billing.tcknEnc) return decrypt(billing.tcknEnc);
  if (billing.taxNumberEnc) return decrypt(billing.taxNumberEnc);
  return '11111111111';
}

// ---------------------------------------------------------------------------
// Fiyatlandırma
// ---------------------------------------------------------------------------
interface PricedLine { categoryId: string; vatPct: Decimal; unitGross: Decimal; qty: number }

async function priceOrder(tx: Tx, sellerId: string, listingType: 'FIXED_PRICE' | 'AUCTION', lines: PricedLine[], s: Settings) {
  const rules = await Promise.all(lines.map((l) => resolveRule(tx, { categoryId: l.categoryId, sellerId, listingType })));
  const serviceFee = Decimal.max(0, ...rules.map((r) => r.serviceFee));
  const shippingDeductionPct = Decimal.max(0, ...rules.map((r) => r.shippingDeductionPct));
  const gross = lines.reduce((a, l) => a.plus(l.unitGross.times(l.qty)), D(0));
  const shippingFee = gross.gte(s.freeShippingThreshold) ? D(0) : D(s.shippingFlatFee);
  const breakdown = computeBreakdown({
    lines: lines.map((l, i) => ({ unitGross: l.unitGross, qty: l.qty, vatPct: l.vatPct, commissionPct: rules[i]!.commissionPct })),
    shippingFee, serviceFee, shippingDeductionPct, feesVatPct: D(s.feesVatPct),
  });
  return { breakdown, rules };
}

const orderNumber = () => {
  const d = new Date();
  const ymd = `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  return `BP-${ymd}-${randomSuffix(6).toUpperCase()}`;
};

interface ItemSource { productId: string; title: string; image?: string | null; vatPct: Decimal; qty: number }

async function createOrderRow(tx: Tx, p: {
  buyerId: string; sellerId: string; source: OrderSource; groupId: string; auctionId?: string; paymentDueAt: Date;
  b: Breakdown; rules: Awaited<ReturnType<typeof priceOrder>>['rules']; items: ItemSource[];
  snaps: Awaited<ReturnType<typeof loadAddressSnapshots>>;
}) {
  const { b } = p;
  return tx.order.create({
    data: {
      orderNumber: orderNumber(), checkoutGroupId: p.groupId, source: p.source, status: OrderStatus.AWAITING_PAYMENT,
      buyerId: p.buyerId, sellerId: p.sellerId, auctionId: p.auctionId,
      subtotal: b.netTotal.toFixed(2), vatTotal: b.vatTotal.toFixed(2), shippingFee: b.shippingFee.toFixed(2), buyerTotal: b.buyerTotal.toFixed(2),
      commissionAmount: b.commissionTotal.toFixed(2), serviceFeeAmount: b.serviceFee.toFixed(2), shippingDeduction: b.shippingDeduction.toFixed(2),
      feesVatAmount: b.feesVat.toFixed(2), sellerEarning: b.sellerEarning.toFixed(2),
      deliveryAddressSnapshot: p.snaps.delivery, billingAddressSnapshot: p.snaps.billing, paymentDueAt: p.paymentDueAt,
      items: {
        create: p.items.map((it, i) => {
          const l = b.lines[i]!;
          return {
            productId: it.productId, titleSnapshot: it.title, imageSnapshot: it.image ?? null, quantity: it.qty,
            unitPrice: l.net.div(it.qty).toFixed(2), vatRatePct: it.vatPct.toFixed(2), vatAmount: l.vat.toFixed(2), lineTotal: l.gross.toFixed(2),
            commissionPct: p.rules[i]!.commissionPct.toFixed(2), commissionAmount: l.commission.toFixed(2),
          };
        }),
      },
    },
  });
}

// ---------------------------------------------------------------------------
// SEPETTEN SİPARİŞ (satıcı başına bir sipariş, aynı checkoutGroupId)
// ---------------------------------------------------------------------------
export async function createCheckoutFromCart(userId: string, ids: AddressIds): Promise<{ groupId: string }> {
  const settings = await getSettings();
  const groupId = `cg_${randomSuffix(12)}`;

  await prisma.$transaction(async (tx) => {
    const cart = await tx.cartItem.findMany({
      where: { userId },
      include: { product: { include: { seller: true, category: { include: { vatRate: true } }, images: { orderBy: { sortOrder: 'asc' }, take: 1 } } } },
    });
    if (cart.length === 0) throw new OrderError('Sepetiniz boş.');
    const snaps = await loadAddressSnapshots(tx, userId, ids);

    const bySeller = new Map<string, typeof cart>();
    for (const c of cart) {
      const p = c.product;
      if (p.deletedAt || p.status !== ProductStatus.ACTIVE || p.listingType !== 'FIXED_PRICE' || !p.price) throw new OrderError(`"${p.title}" artık satışta değil.`);
      if (p.seller.status !== 'APPROVED') throw new OrderError(`"${p.title}" satıcısı şu an satış yapamıyor.`);
      if (p.seller.userId === userId) throw new OrderError('Kendi ürününüzü satın alamazsınız.');
      const arr = bySeller.get(p.sellerId) ?? [];
      arr.push(c);
      bySeller.set(p.sellerId, arr);
    }

    for (const [sellerId, items] of bySeller) {
      // Stok: koşullu azaltma (stok >= adet), yarış durumunda eksiye düşmez
      for (const c of items) {
        const r = await tx.product.updateMany({ where: { id: c.productId, stock: { gte: c.quantity }, status: ProductStatus.ACTIVE }, data: { stock: { decrement: c.quantity } } });
        if (r.count !== 1) throw new OrderError(`"${c.product.title}" için yeterli stok yok.`);
        await tx.product.updateMany({ where: { id: c.productId, stock: 0 }, data: { status: ProductStatus.SOLD } });
      }
      const lines: PricedLine[] = items.map((c) => ({ categoryId: c.product.categoryId, vatPct: D(c.product.category.vatRate.ratePct), unitGross: D(c.product.price!), qty: c.quantity }));
      const { breakdown, rules } = await priceOrder(tx, sellerId, 'FIXED_PRICE', lines, settings);
      await createOrderRow(tx, {
        buyerId: userId, sellerId, source: OrderSource.CART, groupId, paymentDueAt: new Date(Date.now() + settings.cartPaymentMinutes * 60_000),
        b: breakdown, rules, snaps,
        items: items.map((c, i) => ({ productId: c.productId, title: c.product.title, image: c.product.images[0]?.url, vatPct: lines[i]!.vatPct, qty: c.quantity })),
      });
    }
    await tx.cartItem.deleteMany({ where: { userId } });
  }, { timeout: 15_000 });

  return { groupId };
}

// ---------------------------------------------------------------------------
// KAZANILAN MEZATTAN SİPARİŞ
// ---------------------------------------------------------------------------
export async function createCheckoutFromAuction(userId: string, auctionId: string, ids: AddressIds): Promise<{ groupId: string }> {
  const settings = await getSettings();
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Auction" WHERE id = ${auctionId} FOR UPDATE`;
    const a = await tx.auction.findUnique({
      where: { id: auctionId },
      include: { order: true, product: { include: { category: { include: { vatRate: true } }, images: { orderBy: { sortOrder: 'asc' }, take: 1 } } } },
    });
    if (!a || a.winnerId !== userId) throw new OrderError('Bu mezatın kazananı siz değilsiniz.');
    if (a.status !== AuctionStatus.ENDED_PENDING_PAYMENT || !a.paymentDueAt || !a.finalPrice) throw new OrderError('Bu mezat için ödeme yapılamaz.');
    if (a.paymentDueAt <= new Date()) throw new OrderError('Ödeme süresi doldu.');

    const snaps = await loadAddressSnapshots(tx, userId, ids);
    if (a.order) {
      if (a.order.status !== OrderStatus.AWAITING_PAYMENT) throw new OrderError('Bu mezat için sipariş zaten oluşturulmuş.');
      await tx.order.update({ where: { id: a.order.id }, data: { deliveryAddressSnapshot: snaps.delivery, billingAddressSnapshot: snaps.billing } });
      return { groupId: a.order.checkoutGroupId! };
    }
    const lines: PricedLine[] = [{ categoryId: a.product.categoryId, vatPct: D(a.product.category.vatRate.ratePct), unitGross: D(a.finalPrice), qty: 1 }];
    const { breakdown, rules } = await priceOrder(tx, a.sellerId, 'AUCTION', lines, settings);
    const groupId = `cg_${randomSuffix(12)}`;
    await createOrderRow(tx, {
      buyerId: userId, sellerId: a.sellerId, source: OrderSource.AUCTION, groupId, auctionId: a.id, paymentDueAt: a.paymentDueAt,
      b: breakdown, rules, snaps, items: [{ productId: a.productId, title: a.product.title, image: a.product.images[0]?.url, vatPct: lines[0]!.vatPct, qty: 1 }],
    });
    return { groupId };
  }, { timeout: 15_000 });
}

// ---------------------------------------------------------------------------
// ÖDENMEMİŞ SİPARİŞİ İPTAL (sepet siparişleri; stok iade edilir)
// ---------------------------------------------------------------------------
export async function cancelUnpaidOrder(tx: Tx, orderId: string, reason: string): Promise<boolean> {
  const o = await tx.order.findUnique({ where: { id: orderId }, include: { items: true } });
  if (!o || o.status !== OrderStatus.AWAITING_PAYMENT) return false;
  const r = await tx.order.updateMany({ where: { id: orderId, status: OrderStatus.AWAITING_PAYMENT }, data: { status: OrderStatus.CANCELLED, cancelledAt: new Date(), cancelReason: reason } });
  if (r.count !== 1) return false;
  if (o.source !== OrderSource.AUCTION) await restoreStock(tx, o.items);
  return true;
}

export async function restoreStock(tx: Tx, items: { productId: string; quantity: number }[]): Promise<void> {
  for (const it of items) {
    await tx.product.update({ where: { id: it.productId }, data: { stock: { increment: it.quantity } } });
    await tx.product.updateMany({ where: { id: it.productId, status: ProductStatus.SOLD, stock: { gt: 0 }, auctions: { none: {} } }, data: { status: ProductStatus.ACTIVE } });
  }
}

// ---------------------------------------------------------------------------
// ÖDEME BAŞARILI -> sipariş ödendi + havuz (escrow) kaydı
// ---------------------------------------------------------------------------
export async function markOrderPaid(tx: Tx, orderId: string): Promise<boolean> {
  const s = await getSettings();
  const o = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { seller: { select: { userId: true } }, items: true } });
  const upd = await tx.order.updateMany({
    where: { id: orderId, status: OrderStatus.AWAITING_PAYMENT },
    data: { status: OrderStatus.PAID, paidAt: new Date(), shipByDeadline: new Date(Date.now() + s.shipByDays * 86_400_000) },
  });
  if (upd.count !== 1) return false; // zaten işlenmiş (idempotent)

  await tx.escrowHold.create({
    data: {
      orderId, sellerId: o.sellerId, heldAmount: o.buyerTotal,
      platformAmount: D(o.buyerTotal).minus(D(o.sellerEarning)).toFixed(2), sellerAmount: o.sellerEarning,
    },
  });
  if (o.auctionId) {
    await tx.auction.update({ where: { id: o.auctionId }, data: { status: AuctionStatus.COMPLETED, version: { increment: 1 } } });
    await tx.product.updateMany({ where: { id: o.items[0]!.productId }, data: { status: ProductStatus.SOLD, stock: 0 } });
  }
  await tx.notification.createMany({
    data: [
      { userId: o.buyerId, type: 'ORDER_UPDATE', title: 'Ödemeniz alındı', body: `${o.orderNumber} numaralı siparişiniz satıcıya iletildi.`, data: { orderId } },
      { userId: o.seller.userId, type: 'ORDER_UPDATE', title: 'Yeni sipariş', body: `${o.orderNumber} ödendi. ${s.shipByDays} gün içinde kargolayın.`, data: { orderId } },
    ],
  });
  return true;
}
