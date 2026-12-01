import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/inputs';
import { Card, PageHeader, Stat, TableWrap, Td, Th } from '@/components/ui/misc';
import { prisma } from '@/lib/db';
import { formatTRY } from '@/lib/format';

export const metadata = { title: 'Raporlar' };
export const dynamic = 'force-dynamic';

const REVENUE_STATUS = ['PAID', 'PREPARING', 'SHIPPED', 'DELIVERED', 'COMPLETED', 'DISPUTED'] as const;
const ymd = (d: Date) => new Date(d.getTime() + 3 * 3600_000).toISOString().slice(0, 10);
const startOfDayTR = (s: string) => new Date(`${s}T00:00:00+03:00`);

export default async function Reports({ searchParams }: { searchParams: { from?: string; to?: string } }) {
  const today = ymd(new Date());
  const from = /^\d{4}-\d{2}-\d{2}$/.test(searchParams.from ?? '') ? searchParams.from! : ymd(new Date(Date.now() - 29 * 86_400_000));
  const to = /^\d{4}-\d{2}-\d{2}$/.test(searchParams.to ?? '') ? searchParams.to! : today;
  const gte = startOfDayTR(from);
  const lt = new Date(startOfDayTR(to).getTime() + 86_400_000);
  const where = { paidAt: { gte, lt }, status: { in: [...REVENUE_STATUS] as never[] } };

  const [agg, carrierCost, bySeller, byCategory, daily, refunds] = await Promise.all([
    prisma.order.aggregate({ where, _count: true, _sum: { buyerTotal: true, subtotal: true, vatTotal: true, shippingFee: true, commissionAmount: true, serviceFeeAmount: true, feesVatAmount: true, shippingDeduction: true, sellerEarning: true } }),
    prisma.shipment.aggregate({ where: { order: where }, _sum: { shippingCost: true } }),
    prisma.order.groupBy({ by: ['sellerId'], where, _sum: { buyerTotal: true, commissionAmount: true }, _count: true, orderBy: { _sum: { buyerTotal: 'desc' } }, take: 15 }),
    prisma.$queryRaw<{ name: string; orders: number; gross: string; commission: string }[]>`
      SELECT c.name, COUNT(DISTINCT o.id)::int AS orders, SUM(oi."lineTotal")::text AS gross, SUM(oi."commissionAmount")::text AS commission
      FROM "OrderItem" oi JOIN "Order" o ON o.id = oi."orderId" JOIN "Product" p ON p.id = oi."productId" JOIN "Category" c ON c.id = p."categoryId"
      WHERE o."paidAt" >= ${gte} AND o."paidAt" < ${lt} AND o.status IN ('PAID','PREPARING','SHIPPED','DELIVERED','COMPLETED','DISPUTED')
      GROUP BY c.name ORDER BY SUM(oi."lineTotal") DESC LIMIT 15`,
    prisma.$queryRaw<{ day: string; total: string; n: number }[]>`
      SELECT to_char(o."paidAt" AT TIME ZONE 'Europe/Istanbul', 'YYYY-MM-DD') AS day, SUM(o."buyerTotal")::text AS total, COUNT(*)::int AS n
      FROM "Order" o WHERE o."paidAt" >= ${gte} AND o."paidAt" < ${lt} AND o.status IN ('PAID','PREPARING','SHIPPED','DELIVERED','COMPLETED','DISPUTED')
      GROUP BY 1 ORDER BY 1`,
    prisma.refund.aggregate({ where: { status: 'SUCCEEDED', processedAt: { gte, lt } }, _sum: { amount: true } }),
  ]);
  const sellers = await prisma.sellerProfile.findMany({ where: { id: { in: bySeller.map((s) => s.sellerId) } }, select: { id: true, storeName: true } });
  const name = (id: string) => sellers.find((s) => s.id === id)?.storeName ?? id;
  const n = (v: { toString(): string } | null | undefined) => Number(v?.toString() ?? 0);
  const s = agg._sum;
  const platformIncome = n(s.commissionAmount) + n(s.serviceFeeAmount) + n(s.shippingDeduction) + n(s.shippingFee);
  const profit = platformIncome - n(carrierCost._sum.shippingCost);
  const maxDay = Math.max(1, ...daily.map((d) => Number(d.total)));

  return (
    <>
      <PageHeader title="Raporlar" description="Tarihler İstanbul saatine göredir. Rakamlar ödenmiş siparişlere dayanır (iptal/iade edilenler hariç)." actions={<Link href={`/admin/reports/export?from=${from}&to=${to}`} className="inline-flex h-10 items-center rounded border border-line bg-surface px-4 text-sm hover:bg-paper">CSV indir</Link>} />
      <form className="mb-6 flex flex-wrap items-end gap-2"><label className="grid gap-1 text-sm">Başlangıç<Input type="date" name="from" defaultValue={from} /></label><label className="grid gap-1 text-sm">Bitiş<Input type="date" name="to" defaultValue={to} /></label><Button variant="outline">Uygula</Button></form>

      <div className="mb-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Ciro (alıcı ödemeleri)" value={formatTRY(s.buyerTotal ?? 0)} hint={`${agg._count} sipariş`} />
        <Stat label="Komisyon + hizmet bedeli" value={formatTRY(n(s.commissionAmount) + n(s.serviceFeeAmount))} hint="KDV hariç" />
        <Stat label="Tahmini platform brüt kârı" value={formatTRY(profit)} hint="Komisyon + hizmet + kesinti + kargo geliri − kargo maliyeti (girilmişse)" />
        <Stat label="Satıcılara hak ediş" value={formatTRY(s.sellerEarning ?? 0)} />
        <Stat label="Ürün KDV'si" value={formatTRY(s.vatTotal ?? 0)} hint="Satıcılar tarafından beyan edilir" />
        <Stat label="Komisyon/hizmet KDV'si" value={formatTRY(s.feesVatAmount ?? 0)} hint="Platform beyanı" />
        <Stat label="Kargo geliri" value={formatTRY(s.shippingFee ?? 0)} />
        <Stat label="Yapılan iadeler" value={formatTRY(refunds._sum.amount ?? 0)} />
      </div>

      <Card className="mb-8 p-4"><h2 className="mb-3 font-medium">Günlük ciro</h2>
        {daily.length === 0 ? <p className="text-sm text-muted">Bu aralıkta satış yok.</p> : <ul className="space-y-1 text-xs">{daily.map((d) => <li key={d.day} className="flex items-center gap-2"><span className="w-20 shrink-0 text-muted">{d.day}</span><span className="h-3 rounded bg-primary" style={{ width: `${Math.max(2, (Number(d.total) / maxDay) * 100)}%` }} /><span className="tnum">{formatTRY(d.total)} · {d.n}</span></li>)}</ul>}</Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <div><h2 className="mb-2 font-medium">Satıcı bazında</h2><TableWrap><thead><tr><Th>Satıcı</Th><Th>Sipariş</Th><Th>Ciro</Th><Th>Komisyon</Th></tr></thead><tbody>
          {bySeller.map((r) => <tr key={r.sellerId}><Td>{name(r.sellerId)}</Td><Td>{r._count}</Td><Td className="tnum">{formatTRY(r._sum.buyerTotal)}</Td><Td className="tnum">{formatTRY(r._sum.commissionAmount)}</Td></tr>)}</tbody></TableWrap></div>
        <div><h2 className="mb-2 font-medium">Kategori bazında</h2><TableWrap><thead><tr><Th>Kategori</Th><Th>Sipariş</Th><Th>Ciro</Th><Th>Komisyon</Th></tr></thead><tbody>
          {byCategory.map((r) => <tr key={r.name}><Td>{r.name}</Td><Td>{r.orders}</Td><Td className="tnum">{formatTRY(r.gross)}</Td><Td className="tnum">{formatTRY(r.commission)}</Td></tr>)}</tbody></TableWrap></div>
      </div>
    </>
  );
}
