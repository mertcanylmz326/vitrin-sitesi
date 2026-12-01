import { Prisma, ShipmentStatus } from '@prisma/client';
import { randomDigits } from '@/lib/crypto';
import { prisma } from '@/lib/db';
import { completeOrder } from './escrow';
import { queueSalesInvoice } from './invoices';
import { OrderError } from './orders';
import { refundOrder } from './refunds';
import { getSettings } from './settings';

export const CARRIERS = { YURTICI: 'Yurtiçi Kargo', ARAS: 'Aras Kargo', MNG: 'MNG Kargo', SURAT: 'Sürat Kargo', PTT: 'PTT Kargo' } as const;
export type CarrierCode = keyof typeof CARRIERS;

/**
 * Kargo firması entegrasyonu: gerçek firmaların (Yurtiçi/Aras/MNG...) servisleri kurumsal sözleşme ister.
 * Bu fonksiyon sözleşmeli API çağrısının yerini tutar (takip no/barkod üretir). Gerçek adaptörde
 * etiket PDF'i firmanın API'sinden alınır.
 */
async function createLabel(carrier: CarrierCode) {
  return { trackingNumber: `${carrier.slice(0, 2)}${randomDigits(10)}`, barcode: `BP${randomDigits(12)}` };
}

export async function createShipment(p: { orderId: string; sellerId: string; carrier: CarrierCode }): Promise<void> {
  if (!(p.carrier in CARRIERS)) throw new OrderError('Geçersiz kargo firması.');
  const label = await createLabel(p.carrier);
  await prisma.$transaction(async (tx) => {
    const o = await tx.order.findFirst({ where: { id: p.orderId, sellerId: p.sellerId }, include: { items: { select: { quantity: true } } } });
    if (!o) throw new OrderError('Sipariş bulunamadı.');
    const upd = await tx.order.updateMany({ where: { id: o.id, status: { in: ['PAID', 'PREPARING'] } }, data: { status: 'SHIPPED', shippedAt: new Date() } });
    if (upd.count !== 1) throw new OrderError('Bu sipariş kargolanabilir durumda değil.');
    const s = await tx.shipment.create({
      data: { orderId: o.id, carrier: p.carrier, trackingNumber: label.trackingNumber, barcode: label.barcode, status: 'LABEL_CREATED', payer: 'BUYER', shippedAt: new Date() },
    });
    await tx.shipmentEvent.create({ data: { shipmentId: s.id, status: 'LABEL_CREATED', description: 'Kargo etiketi oluşturuldu', occurredAt: new Date() } });
    await tx.shipment.update({ where: { id: s.id }, data: { labelUrl: `/api/shipments/${s.id}/label` } });
    await queueSalesInvoice(tx, o.id);
    await tx.notification.create({ data: { userId: o.buyerId, type: 'ORDER_UPDATE', title: 'Siparişiniz kargoya verildi', body: `${CARRIERS[p.carrier]} takip no: ${label.trackingNumber}`, data: { orderId: o.id } } });
  });
}

export async function markPreparing(orderId: string, sellerId: string): Promise<void> {
  const r = await prisma.order.updateMany({ where: { id: orderId, sellerId, status: 'PAID' }, data: { status: 'PREPARING' } });
  if (r.count !== 1) throw new OrderError('Sipariş hazırlanıyor durumuna alınamadı.');
}

/** Kargo webhook'u / yönetici düzeltmesi: durum olayı işler. DELIVERED sipariş akışını ilerletir. */
export async function applyShipmentEvent(p: { trackingNumber: string; status: ShipmentStatus; description?: string; location?: string; at?: Date }): Promise<void> {
  const s = await getSettings();
  await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    const sh = await tx.shipment.findUnique({ where: { trackingNumber: p.trackingNumber }, include: { order: true } });
    if (!sh) throw new OrderError('Gönderi bulunamadı.');
    await tx.shipmentEvent.create({ data: { shipmentId: sh.id, status: p.status, description: p.description, location: p.location, occurredAt: p.at ?? new Date() } });
    const delivered = p.status === 'DELIVERED';
    await tx.shipment.update({ where: { id: sh.id }, data: { status: p.status, deliveredAt: delivered ? new Date() : undefined } });
    if (delivered) {
      const r = await tx.order.updateMany({ where: { id: sh.orderId, status: 'SHIPPED' }, data: { status: 'DELIVERED', deliveredAt: new Date(), autoConfirmAt: new Date(Date.now() + s.autoConfirmDays * 86_400_000) } });
      if (r.count === 1) await tx.notification.create({ data: { userId: sh.order.buyerId, type: 'ORDER_UPDATE', title: 'Siparişiniz teslim edildi', body: `${s.autoConfirmDays} gün içinde sorun bildirmezseniz sipariş otomatik onaylanır.`, data: { orderId: sh.orderId } } });
    }
  });
}

export async function confirmDelivery(orderId: string, buyerId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const o = await tx.order.findFirst({ where: { id: orderId, buyerId } });
    if (!o) throw new OrderError('Sipariş bulunamadı.');
    if (!(await completeOrder(tx, orderId))) throw new OrderError('Sipariş onaylanabilir durumda değil.');
    await tx.notification.create({ data: { userId: (await tx.sellerProfile.findUniqueOrThrow({ where: { id: o.sellerId } })).userId, type: 'ORDER_UPDATE', title: 'Alıcı teslimi onayladı', body: `${o.orderNumber} tamamlandı; hak edişiniz iade süresi sonunda hazır olur.`, data: { orderId } } });
  });
}

export async function autoConfirmDelivered(): Promise<number> {
  const due = await prisma.order.findMany({ where: { status: 'DELIVERED', autoConfirmAt: { lte: new Date() }, disputes: { none: { status: { in: ['OPEN', 'AWAITING_SELLER', 'AWAITING_BUYER', 'UNDER_REVIEW'] } } } }, select: { id: true }, take: 100 });
  let n = 0;
  for (const o of due) if (await prisma.$transaction((tx) => completeOrder(tx, o.id))) n++;
  return n;
}

/** Satıcı süresinde kargolamazsa sipariş iptal + alıcıya tam iade. */
export async function cancelLateShipments(): Promise<number> {
  const late = await prisma.order.findMany({ where: { status: { in: ['PAID', 'PREPARING'] }, shipByDeadline: { lt: new Date() } }, select: { id: true, orderNumber: true, seller: { select: { userId: true } } }, take: 20 });
  let n = 0;
  for (const o of late) {
    try {
      await refundOrder({ orderId: o.id, reason: 'Satıcı süresinde kargolamadı', cancel: true });
      await prisma.notification.create({ data: { userId: o.seller.userId, type: 'ORDER_UPDATE', title: 'Sipariş iptal edildi', body: `${o.orderNumber} süresinde kargolanmadığı için iptal edildi ve alıcıya iade yapıldı.`, data: { orderId: o.id } } });
      n++;
    } catch (e) { console.error('geç kargo iptali başarısız', o.id, e); }
  }
  return n;
}
