import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { audit } from './audit';
import { D } from './breakdown';
import { queueCommissionInvoice } from './invoices';
import { appendLedger, type LedgerInput } from './ledger';
import { OrderError } from './orders';
import { paymentProvider } from './payments/index';
import { getSettings } from './settings';

const OPEN_DISPUTE = ['OPEN', 'AWAITING_SELLER', 'AWAITING_BUYER', 'UNDER_REVIEW'] as const;

/** Sipariş tamamlandı (alıcı onayı / otomatik onay): iade süresi sonunda hak ediş serbest bırakılabilir hale gelir. */
export async function completeOrder(tx: Prisma.TransactionClient, orderId: string): Promise<boolean> {
  const s = await getSettings();
  const r = await tx.order.updateMany({ where: { id: orderId, status: { in: ['SHIPPED', 'DELIVERED'] } }, data: { status: 'COMPLETED', completedAt: new Date() } });
  if (r.count !== 1) return false;
  await tx.escrowHold.updateMany({ where: { orderId, status: 'HELD' }, data: { releaseEligibleAt: new Date(Date.now() + s.escrowHoldDays * 86_400_000) } });
  return true;
}

/**
 * Havuzdaki parayı satıcıya serbest bırakır: sağlayıcıda kalem onayı + cari hesaba alacak/borç kayıtları.
 * Sağlayıcı çağrısı DB transaction'ı dışında yapılır (idempotent); DB tarafı kilit altında tek seferde işlenir.
 */
export async function releaseEscrow(orderId: string, actorId: string | null): Promise<void> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { escrow: true, items: true, seller: true, payments: true, disputes: { where: { status: { in: [...OPEN_DISPUTE] } }, select: { id: true } } },
  });
  if (!order?.escrow) throw new OrderError('Havuz kaydı bulunamadı.');
  if (!['HELD', 'RELEASE_PENDING'].includes(order.escrow.status)) throw new OrderError('Bu kayıt serbest bırakılabilir durumda değil.');
  if (order.status !== 'COMPLETED') throw new OrderError('Sipariş tamamlanmadan hak ediş serbest bırakılamaz.');
  if (order.disputes.length > 0) throw new OrderError('Açık ihtilaf var.');

  const provider = paymentProvider();
  const pay = order.payments.find((p) => p.status === 'SUCCEEDED' || p.status === 'PARTIALLY_REFUNDED');
  const itemTx = (pay?.rawResponse as { itemTx?: Record<string, string> } | null)?.itemTx ?? {};
  for (const id of [...order.items.map((i) => i.id), `ship-${order.id}`]) {
    const t = itemTx[id];
    if (t) await provider.approveItem(t);
  }

  const s = await getSettings();
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "EscrowHold" WHERE "orderId" = ${orderId} FOR UPDATE`;
    const esc = await tx.escrowHold.findUniqueOrThrow({ where: { orderId } });
    if (!['HELD', 'RELEASE_PENDING'].includes(esc.status)) return; // başka istek işledi

    const gross = D(order.subtotal).plus(D(order.vatTotal));
    const refunded = pay ? D(pay.refundedAmount) : D(0);
    const entries: LedgerInput[] = [
      { type: 'SALE_REVENUE', amount: gross, orderId, description: `${order.orderNumber} satış bedeli (KDV dahil)` },
      { type: 'COMMISSION', amount: D(order.commissionAmount).neg(), orderId, description: `${order.orderNumber} komisyon` },
      { type: 'SERVICE_FEE', amount: D(order.serviceFeeAmount).neg(), orderId, description: `${order.orderNumber} hizmet bedeli` },
      { type: 'VAT_ON_FEES', amount: D(order.feesVatAmount).neg(), orderId, description: `${order.orderNumber} komisyon/hizmet KDV` },
      { type: 'SHIPPING_DEDUCTION', amount: D(order.shippingDeduction).neg(), orderId, description: `${order.orderNumber} kargo anlaşma kesintisi` },
      { type: 'REFUND_REVERSAL', amount: refunded.neg(), orderId, description: `${order.orderNumber} kısmi iade` },
    ];
    const net = entries.reduce((a, e) => a.plus(e.amount), D(0));
    if (!net.eq(D(esc.sellerAmount))) throw new Error(`Hak ediş uyuşmazlığı: defter ${net} / havuz ${esc.sellerAmount}`);

    const balance = await appendLedger(tx, order.sellerId, entries);
    await tx.escrowHold.update({ where: { orderId }, data: { status: 'RELEASED', releasedAt: new Date(), releasedById: actorId } });

    if (s.autoSettlement) {
      // Ödeme sağlayıcı (Iyzico Pazaryeri) satıcının IBAN'ına kendisi aktarır: defterde çıkış kaydı
      const payout = await tx.payout.create({
        data: { sellerId: order.sellerId, amount: net.toFixed(2), status: 'PAID', ibanSnapshot: order.seller.iban, holderSnapshot: order.seller.ibanHolderName, providerRef: 'provider-auto-settlement', approvedAt: new Date(), paidAt: new Date() },
      });
      await appendLedger(tx, order.sellerId, [{ type: 'PAYOUT', amount: net.neg(), orderId, payoutId: payout.id, description: `${order.orderNumber} otomatik aktarım` }]);
    }
    await queueCommissionInvoice(tx, orderId);
    await audit(tx, { actorId, action: 'ESCROW_RELEASED', entityType: 'Order', entityId: orderId, after: { net: net.toFixed(2), balanceAfter: balance.toFixed(2) } });
    await tx.notification.create({ data: { userId: order.seller.userId, type: 'PAYOUT_UPDATE', title: 'Hak edişiniz hesabınıza yansıdı', body: `${order.orderNumber}: ${net.toFixed(2)} TL`, data: { orderId } } });
  }, { timeout: 20_000 });
}

/** Cron: iade süresi dolan havuzları RELEASE_PENDING yapar (admin onayı) ya da ayara göre doğrudan serbest bırakır. */
export async function maintainEscrow(): Promise<{ pending: number; released: number }> {
  const s = await getSettings();
  const due = await prisma.escrowHold.findMany({
    where: { status: 'HELD', releaseEligibleAt: { lte: new Date() }, order: { status: 'COMPLETED', disputes: { none: { status: { in: [...OPEN_DISPUTE] } } } } },
    select: { orderId: true }, take: 50,
  });
  let released = 0;
  for (const d of due) {
    if (s.autoReleaseEscrow) {
      try { await releaseEscrow(d.orderId, null); released++; } catch (e) { console.error('otomatik serbest bırakma başarısız', d.orderId, e); }
    } else {
      await prisma.escrowHold.updateMany({ where: { orderId: d.orderId, status: 'HELD' }, data: { status: 'RELEASE_PENDING' } });
    }
  }
  return { pending: s.autoReleaseEscrow ? 0 : due.length, released };
}
