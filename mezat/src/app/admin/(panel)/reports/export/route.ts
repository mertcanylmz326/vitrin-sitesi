import { prisma } from '@/lib/db';
import { getCurrentUser } from '@/lib/rbac';

export const dynamic = 'force-dynamic';

/** CSV enjeksiyonuna karşı: =, +, -, @ ile başlayan hücrelerin başına ' eklenir. */
const cell = (v: unknown): string => {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

export async function GET(req: Request) {
  const u = await getCurrentUser();
  if (!u || u.role !== 'ADMIN' || u.status !== 'ACTIVE') return new Response('Forbidden', { status: 403 });
  const url = new URL(req.url);
  const ok = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  const from = ok(url.searchParams.get('from'));
  const to = ok(url.searchParams.get('to'));
  if (!from || !to) return new Response('Bad request', { status: 400 });
  const gte = new Date(`${from}T00:00:00+03:00`);
  const lt = new Date(new Date(`${to}T00:00:00+03:00`).getTime() + 86_400_000);
  const rows = await prisma.order.findMany({
    where: { paidAt: { gte, lt }, status: { in: ['PAID', 'PREPARING', 'SHIPPED', 'DELIVERED', 'COMPLETED', 'DISPUTED', 'REFUNDED'] } },
    orderBy: { paidAt: 'asc' }, take: 50_000, include: { seller: { select: { storeName: true, taxNumber: true } } },
  });
  const head = ['SiparisNo', 'OdemeTarihi', 'Durum', 'Satici', 'SaticiVergiNo', 'AliciOdedigi', 'UrunKDVHaric', 'UrunKDV', 'Kargo', 'Komisyon', 'HizmetBedeli', 'KomisyonKDV', 'KargoKesintisi', 'SaticiHakedis'];
  const lines = rows.map((o) => [o.orderNumber, o.paidAt?.toISOString(), o.status, o.seller.storeName, o.seller.taxNumber, o.buyerTotal, o.subtotal, o.vatTotal, o.shippingFee, o.commissionAmount, o.serviceFeeAmount, o.feesVatAmount, o.shippingDeduction, o.sellerEarning].map(cell).join(','));
  await prisma.auditLog.create({ data: { actorId: u.id, action: 'REPORT_EXPORTED', entityType: 'Report', entityId: `${from}_${to}`, after: { rows: rows.length } } });
  return new Response('\uFEFF' + [head.join(','), ...lines].join('\r\n'), {
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="siparisler_${from}_${to}.csv"`, 'Cache-Control': 'no-store' },
  });
}
