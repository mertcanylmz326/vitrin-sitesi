import Decimal from 'decimal.js';
import { prisma } from '@/lib/db';
import { audit } from './audit';
import { D } from './breakdown';
import { queueCreditNote } from './invoices';
import { OrderError, restoreStock } from './orders';
import { paymentProvider } from './payments/index';

interface Part { id: string; tx: string; capacity: Decimal }

/**
 * Siparişi tamamen ya da kısmen alıcıya iade eder (ödeme sağlayıcı üzerinden, kalem bazlı).
 * Hak ediş henüz serbest bırakılmadığı için (HELD / FROZEN) satıcı bakiyesi etkilenmez; kısmi iade satıcı payından düşülür.
 * Sağlayıcı çağrıları kalem kalem kaydedilir: ortada hata olursa yapılan iadeler kayıtlıdır, işlem tekrar edilebilir.
 */
export async function refundOrder(p: { orderId: string; amount?: Decimal; reason: string; disputeId?: string; actorId?: string | null; cancel?: boolean; ip?: string }): Promise<{ refunded: Decimal; full: boolean }> {
  const order = await prisma.order.findUniqueOrThrow({
    where: { id: p.orderId },
    include: { items: true, escrow: true, payments: { where: { status: { in: ['SUCCEEDED', 'PARTIALLY_REFUNDED'] } } } },
  });
  const payment = order.payments[0];
  if (!payment) throw new OrderError('İade edilecek başarılı ödeme bulunamadı.');
  if (order.escrow?.status === 'RELEASED') throw new OrderError('Hak ediş serbest bırakılmış; iade manuel muhasebe işlemi gerektirir.');

  const total = D(order.buyerTotal);
  const already = D(payment.refundedAmount);
  const remaining = total.minus(already);
  const amount = p.amount ?? remaining;
  if (amount.lte(0) || amount.gt(remaining)) throw new OrderError('İade tutarı geçersiz.');
  const isFull = already.plus(amount).eq(total);
  if (!isFull && order.escrow && amount.gt(D(order.escrow.sellerAmount))) throw new OrderError('Kısmi iade, satıcı payından fazla olamaz.');

  const itemTx = (payment.rawResponse as { itemTx?: Record<string, string> } | null)?.itemTx ?? {};
  const parts: Part[] = [
    ...order.items.map((i) => ({ id: i.id, tx: itemTx[i.id] ?? '', capacity: D(i.lineTotal) })),
    ...(D(order.shippingFee).gt(0) ? [{ id: `ship-${order.id}`, tx: itemTx[`ship-${order.id}`] ?? '', capacity: D(order.shippingFee) }] : []),
  ];

  // Önceki iadelerin kapasiteyi tükettiği sabit sıra: aynı sıra tekrarlandığında çakışma olmaz.
  let skip = already;
  let left = amount;
  const provider = paymentProvider();
  for (const part of parts) {
    let cap = part.capacity;
    if (skip.gt(0)) { const used = Decimal.min(skip, cap); cap = cap.minus(used); skip = skip.minus(used); }
    if (left.lte(0) || cap.lte(0)) continue;
    const take = Decimal.min(cap, left);
    if (!part.tx) throw new OrderError('Sağlayıcı işlem kimliği eksik; iade manuel yapılmalı.');
    const res = await provider.refundItem({ transactionId: part.tx, amount: take.toFixed(2), ip: p.ip ?? '127.0.0.1' });
    await prisma.$transaction([
      prisma.refund.create({ data: { paymentId: payment.id, disputeId: p.disputeId, amount: take.toFixed(2), reason: p.reason, status: 'SUCCEEDED', providerRefundId: res.refundId, processedAt: new Date() } }),
      prisma.payment.update({ where: { id: payment.id }, data: { refundedAmount: { increment: take.toFixed(2) }, status: 'PARTIALLY_REFUNDED' } }),
    ]);
    left = left.minus(take);
  }

  await prisma.$transaction(async (tx) => {
    if (isFull) {
      await tx.payment.update({ where: { id: payment.id }, data: { status: 'REFUNDED' } });
      await tx.order.update({ where: { id: order.id }, data: { status: p.cancel ? 'CANCELLED' : 'REFUNDED', cancelledAt: new Date(), cancelReason: p.cancel ? p.reason : undefined } });
      await tx.escrowHold.updateMany({ where: { orderId: order.id }, data: { status: 'REFUNDED', frozenReason: null } });
      if (order.source !== 'AUCTION' && !order.shippedAt) await restoreStock(tx, order.items);
    } else {
      await tx.escrowHold.updateMany({ where: { orderId: order.id }, data: { sellerAmount: { decrement: amount.toFixed(2) }, heldAmount: { decrement: amount.toFixed(2) } } });
    }
    await queueCreditNote(tx, order.id, amount);
    await audit(tx, { actorId: p.actorId, action: isFull ? 'ORDER_REFUNDED_FULL' : 'ORDER_REFUNDED_PARTIAL', entityType: 'Order', entityId: order.id, after: { amount: amount.toFixed(2), reason: p.reason } });
    await tx.notification.create({ data: { userId: order.buyerId, type: 'ORDER_UPDATE', title: 'İadeniz yapıldı', body: `${order.orderNumber}: ${amount.toFixed(2)} TL kartınıza iade edildi.`, data: { orderId: order.id } } });
  });
  return { refunded: amount, full: isFull };
}
