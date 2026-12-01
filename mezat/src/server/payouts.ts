import Decimal from 'decimal.js';
import { prisma } from '@/lib/db';
import { audit } from './audit';
import { appendLedger, sellerBalance } from './ledger';
import { OrderError } from './orders';
import { getSettings } from './settings';

/** Satıcı hak ediş çekim talebi. Tutar talep anında defterden düşülür (çift talep engellenir). */
export async function requestPayout(sellerId: string, amount?: Decimal): Promise<string> {
  const s = await getSettings();
  return prisma.$transaction(async (tx) => {
    const seller = await tx.sellerProfile.findUniqueOrThrow({ where: { id: sellerId } });
    if (seller.status !== 'APPROVED') throw new OrderError('Mağaza onaylı değil.');
    await tx.$queryRaw`SELECT id FROM "SellerProfile" WHERE id = ${sellerId} FOR UPDATE`;
    const balance = await sellerBalance(tx, sellerId);
    const amt = amount ?? balance;
    if (amt.lt(s.minPayoutAmount)) throw new OrderError(`En az ${s.minPayoutAmount} TL çekebilirsiniz.`);
    if (amt.gt(balance)) throw new OrderError('Talep, kullanılabilir bakiyeden fazla.');
    const p = await tx.payout.create({ data: { sellerId, amount: amt.toFixed(2), status: 'REQUESTED', ibanSnapshot: seller.iban, holderSnapshot: seller.ibanHolderName } });
    await appendLedger(tx, sellerId, [{ type: 'PAYOUT', amount: amt.neg(), payoutId: p.id, description: 'Hak ediş çekim talebi' }]);
    return p.id;
  });
}

export async function markPayoutPaid(payoutId: string, adminId: string, reference: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const r = await tx.payout.updateMany({ where: { id: payoutId, status: 'REQUESTED' }, data: { status: 'PAID', approvedById: adminId, approvedAt: new Date(), paidAt: new Date(), providerRef: reference } });
    if (r.count !== 1) throw new OrderError('Talep ödenebilir durumda değil.');
    const p = await tx.payout.findUniqueOrThrow({ where: { id: payoutId }, include: { seller: { select: { userId: true } } } });
    await audit(tx, { actorId: adminId, action: 'PAYOUT_PAID', entityType: 'Payout', entityId: payoutId, after: { reference, amount: p.amount.toString() } });
    await tx.notification.create({ data: { userId: p.seller.userId, type: 'PAYOUT_UPDATE', title: 'Ödemeniz yapıldı', body: `${p.amount} TL hesabınıza gönderildi (ref: ${reference}).`, data: { payoutId } } });
  });
}

export async function rejectPayout(payoutId: string, adminId: string, reason: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const r = await tx.payout.updateMany({ where: { id: payoutId, status: 'REQUESTED' }, data: { status: 'REJECTED', approvedById: adminId, approvedAt: new Date(), failureReason: reason } });
    if (r.count !== 1) throw new OrderError('Talep reddedilebilir durumda değil.');
    const p = await tx.payout.findUniqueOrThrow({ where: { id: payoutId }, include: { seller: { select: { userId: true } } } });
    await appendLedger(tx, p.sellerId, [{ type: 'ADJUSTMENT', amount: new Decimal(p.amount.toString()), payoutId, description: `Çekim talebi reddedildi: ${reason}` }]);
    await audit(tx, { actorId: adminId, action: 'PAYOUT_REJECTED', entityType: 'Payout', entityId: payoutId, after: { reason } });
    await tx.notification.create({ data: { userId: p.seller.userId, type: 'PAYOUT_UPDATE', title: 'Çekim talebiniz reddedildi', body: reason, data: { payoutId } } });
  });
}
