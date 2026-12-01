import { prisma } from '@/lib/db';
import { maintainEscrow } from './escrow';
import { processInvoiceQueue } from './invoices';
import { dispatchNotifications } from './messaging';
import { cancelUnpaidOrder } from './orders';
import { autoConfirmDelivered, cancelLateShipments } from './shipping';

/** Süresi dolan ödenmemiş sepet siparişlerini iptal eder (stok iade). Devam eden ödeme varsa atlar. */
async function expireUnpaidCartOrders(): Promise<number> {
  const rows = await prisma.order.findMany({
    where: { status: 'AWAITING_PAYMENT', source: { not: 'AUCTION' }, paymentDueAt: { lt: new Date() }, payments: { none: { status: { in: ['INITIATED', 'PENDING_3DS'] }, createdAt: { gt: new Date(Date.now() - 15 * 60_000) } } } },
    select: { id: true }, take: 100,
  });
  let n = 0;
  for (const r of rows) if (await prisma.$transaction((tx) => cancelUnpaidOrder(tx, r.id, 'Ödeme süresi doldu'))) n++;
  return n;
}

/** Mezat ödemesine 6 saatten az kalanlara bir kez hatırlatma; yaklaşan mezat takipçilerine bildirim. */
async function reminders(): Promise<void> {
  const soon = await prisma.auction.findMany({ where: { status: 'ENDED_PENDING_PAYMENT', paymentDueAt: { gt: new Date(), lt: new Date(Date.now() + 6 * 3600_000) }, winnerId: { not: null }, order: { is: null } }, select: { id: true, winnerId: true, paymentDueAt: true, product: { select: { title: true } } }, take: 100 });
  for (const a of soon) {
    const sent = await prisma.notification.findFirst({ where: { userId: a.winnerId!, type: 'PAYMENT_REMINDER', data: { path: ['auctionId'], equals: a.id } }, select: { id: true } });
    if (!sent) await prisma.notification.create({ data: { userId: a.winnerId!, type: 'PAYMENT_REMINDER', title: 'Mezat ödemenizi tamamlayın', body: `"${a.product.title}" için ödeme süresi dolmak üzere.`, data: { auctionId: a.id } } });
  }
  const watches = await prisma.auctionWatch.findMany({ where: { auction: { status: 'SCHEDULED', startsAt: { gt: new Date(), lt: new Date(Date.now() + 30 * 60_000) } } }, include: { auction: { select: { id: true, startsAt: true, product: { select: { title: true } } } } }, take: 200 });
  for (const w of watches) {
    if (w.auction.startsAt.getTime() - Date.now() > w.notifyBeforeMin * 60_000) continue;
    const sent = await prisma.notification.findFirst({ where: { userId: w.userId, type: 'AUCTION_STARTED', data: { path: ['auctionId'], equals: w.auction.id } }, select: { id: true } });
    if (!sent) await prisma.notification.create({ data: { userId: w.userId, type: 'AUCTION_STARTED', title: 'Takip ettiğiniz mezat başlamak üzere', body: `"${w.auction.product.title}" yakında başlıyor.`, data: { auctionId: w.auction.id } } });
  }
}

export async function runMaintenance() {
  const step = async <T>(name: string, fn: () => Promise<T>): Promise<T | { error: string }> => {
    try { return await fn(); } catch (e) { console.error(`[maintenance:${name}]`, e); return { error: String(e instanceof Error ? e.message : e) }; }
  };
  return {
    expiredCartOrders: await step('expire', expireUnpaidCartOrders),
    autoConfirmed: await step('autoConfirm', autoConfirmDelivered),
    lateShipments: await step('lateShip', cancelLateShipments),
    escrow: await step('escrow', maintainEscrow),
    invoices: await step('invoices', () => processInvoiceQueue(20)),
    reminders: await step('reminders', reminders),
    notificationsSent: await step('notify', () => dispatchNotifications(100)),
  };
}
