import type { DisputeReason, OrderStatus } from '@prisma/client';
import Decimal from 'decimal.js';
import { prisma } from '@/lib/db';
import { audit } from './audit';
import { D } from './breakdown';
import { OrderError } from './orders';
import { refundOrder } from './refunds';
import { getSettings } from './settings';

const OPEN = ['OPEN', 'AWAITING_SELLER', 'AWAITING_BUYER', 'UNDER_REVIEW'] as const;
const DISPUTABLE: OrderStatus[] = ['PAID', 'PREPARING', 'SHIPPED', 'DELIVERED', 'COMPLETED'];

/** Alıcı itiraz/iade talebi açar: sipariş ihtilafa girer, havuzdaki para DONDURULUR. */
export async function openDispute(p: { orderId: string; userId: string; reason: DisputeReason; description: string; attachments?: string[]; requestedRefund?: Decimal }): Promise<string> {
  const s = await getSettings();
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${p.orderId} FOR UPDATE`;
    const o = await tx.order.findFirst({ where: { id: p.orderId, buyerId: p.userId }, include: { escrow: true, seller: { select: { userId: true } }, disputes: { where: { status: { in: [...OPEN] } } } } });
    if (!o) throw new OrderError('Sipariş bulunamadı.');
    if (!DISPUTABLE.includes(o.status)) throw new OrderError('Bu sipariş için talep açılamaz.');
    if (o.disputes.length > 0) throw new OrderError('Bu sipariş için zaten açık bir talep var.');
    if (!o.escrow || !['HELD', 'RELEASE_PENDING'].includes(o.escrow.status)) throw new OrderError('İade süresi sona erdi veya ödeme satıcıya aktarıldı. Destek ile iletişime geçin.');

    const d = await tx.dispute.create({
      data: {
        orderId: o.id, openedById: p.userId, reason: p.reason, status: 'AWAITING_SELLER', description: p.description, requestedRefundAmount: p.requestedRefund?.toFixed(2),
        previousOrderStatus: o.status, responseDueAt: new Date(Date.now() + s.disputeResponseDays * 86_400_000),
        messages: { create: { authorId: p.userId, body: p.description, attachments: p.attachments ?? [] } },
      },
    });
    await tx.order.update({ where: { id: o.id }, data: { status: 'DISPUTED' } });
    await tx.escrowHold.update({ where: { orderId: o.id }, data: { status: 'FROZEN', frozenReason: `İhtilaf ${d.id}` } });
    await tx.notification.create({ data: { userId: o.seller.userId, type: 'DISPUTE_UPDATE', title: 'Siparişinize itiraz geldi', body: `${o.orderNumber}: ${s.disputeResponseDays} gün içinde yanıt verin.`, data: { disputeId: d.id, orderId: o.id } } });
    await audit(tx, { actorId: p.userId, action: 'DISPUTE_OPENED', entityType: 'Dispute', entityId: d.id, after: { orderId: o.id, reason: p.reason } });
    return d.id;
  });
}

export async function addDisputeMessage(p: { disputeId: string; userId: string; body: string; attachments?: string[]; internal?: boolean; setStatus?: 'AWAITING_SELLER' | 'AWAITING_BUYER' | 'UNDER_REVIEW' }): Promise<void> {
  const d = await prisma.dispute.findUnique({ where: { id: p.disputeId }, include: { order: { include: { seller: { select: { userId: true } } } } } });
  const u = await prisma.user.findUnique({ where: { id: p.userId }, select: { role: true } });
  if (!d || !u) throw new OrderError('Talep bulunamadı.');
  const isBuyer = d.order.buyerId === p.userId;
  const isSeller = d.order.seller.userId === p.userId;
  const isAdmin = u.role === 'ADMIN';
  if (!isBuyer && !isSeller && !isAdmin) throw new OrderError('Bu talebe mesaj yazamazsınız.');
  if (!(OPEN as readonly string[]).includes(d.status)) throw new OrderError('Talep kapanmış.');

  let status = d.status;
  if (isSeller && d.status === 'AWAITING_SELLER') status = 'UNDER_REVIEW';
  if (isBuyer && d.status === 'AWAITING_BUYER') status = 'UNDER_REVIEW';
  if (isAdmin && p.setStatus) status = p.setStatus;

  await prisma.$transaction([
    prisma.disputeMessage.create({ data: { disputeId: d.id, authorId: p.userId, body: p.body, attachments: p.attachments ?? [], isInternal: isAdmin && !!p.internal } }),
    prisma.dispute.update({ where: { id: d.id }, data: { status } }),
  ]);
}

export type DisputeOutcome = 'REFUND_FULL' | 'REFUND_PARTIAL' | 'REJECT';

export async function resolveDispute(p: { disputeId: string; adminId: string; outcome: DisputeOutcome; amount?: Decimal; resolution: string }): Promise<void> {
  const d = await prisma.dispute.findUnique({ where: { id: p.disputeId }, include: { order: { include: { seller: { select: { userId: true } } } } } });
  if (!d || !(OPEN as readonly string[]).includes(d.status)) throw new OrderError('Talep çözümlenebilir durumda değil.');
  const o = d.order;

  if (p.outcome === 'REFUND_FULL') {
    await refundOrder({ orderId: o.id, reason: `İhtilaf: ${p.resolution}`.slice(0, 200), disputeId: d.id, actorId: p.adminId });
  } else if (p.outcome === 'REFUND_PARTIAL') {
    if (!p.amount) throw new OrderError('Kısmi iade tutarı gerekli.');
    await refundOrder({ orderId: o.id, amount: p.amount, reason: `İhtilaf: ${p.resolution}`.slice(0, 200), disputeId: d.id, actorId: p.adminId });
  }

  await prisma.$transaction(async (tx) => {
    if (p.outcome !== 'REFUND_FULL') {
      // Sipariş ihtilaf öncesi durumuna döner; havuz çözülür. Süre dolmuşsa hemen uygun hale gelir.
      await tx.order.update({ where: { id: o.id }, data: { status: d.previousOrderStatus ?? 'PAID' } });
      await tx.escrowHold.updateMany({ where: { orderId: o.id, status: 'FROZEN' }, data: { status: 'HELD', frozenReason: null, releaseEligibleAt: d.previousOrderStatus === 'COMPLETED' ? new Date() : undefined } });
    }
    await tx.dispute.update({
      where: { id: d.id },
      data: {
        status: p.outcome === 'REFUND_FULL' ? 'RESOLVED_REFUND_FULL' : p.outcome === 'REFUND_PARTIAL' ? 'RESOLVED_REFUND_PARTIAL' : 'RESOLVED_REJECTED',
        resolution: p.resolution, refundAmount: p.outcome === 'REFUND_FULL' ? D(o.buyerTotal).toFixed(2) : p.amount?.toFixed(2), resolvedById: p.adminId, resolvedAt: new Date(),
      },
    });
    await audit(tx, { actorId: p.adminId, action: 'DISPUTE_RESOLVED', entityType: 'Dispute', entityId: d.id, after: { outcome: p.outcome, amount: p.amount?.toFixed(2) ?? null } });
    await tx.notification.createMany({
      data: [
        { userId: o.buyerId, type: 'DISPUTE_UPDATE', title: 'Talebiniz sonuçlandı', body: p.resolution.slice(0, 200), data: { disputeId: d.id, orderId: o.id } },
        { userId: o.seller.userId, type: 'DISPUTE_UPDATE', title: 'İhtilaf sonuçlandı', body: p.resolution.slice(0, 200), data: { disputeId: d.id, orderId: o.id } },
      ],
    });
  });
}
