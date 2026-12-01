import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Badge, Card, PageHeader, TableWrap, Td, Th } from '@/components/ui/misc';
import { prisma } from '@/lib/db';
import { formatDate, formatTRY, ORDER_STATUS_LABEL } from '@/lib/format';
import { retryInvoiceAction } from '../actions';

export const metadata = { title: 'Siparişler' };
export const dynamic = 'force-dynamic';

export default async function AdminOrders({ searchParams }: { searchParams: { q?: string; s?: string } }) {
  const q = searchParams.q?.trim();
  const [orders, badInvoices] = await Promise.all([
    prisma.order.findMany({
      where: { ...(q ? { OR: [{ orderNumber: { contains: q, mode: 'insensitive' } }, { buyer: { email: { contains: q, mode: 'insensitive' } } }, { seller: { storeName: { contains: q, mode: 'insensitive' } } }] } : {}), ...(searchParams.s ? { status: searchParams.s as never } : {}) },
      orderBy: { createdAt: 'desc' }, take: 100, include: { buyer: { select: { email: true } }, seller: { select: { storeName: true } } },
    }),
    prisma.invoice.findMany({ where: { status: 'ERROR' }, take: 10, include: { order: { select: { orderNumber: true } } } }),
  ]);
  return (
    <>
      <PageHeader title="Siparişler" />
      {badInvoices.length > 0 && (
        <Card className="mb-6 border-live p-4"><h2 className="mb-2 font-medium">Gönderilemeyen faturalar</h2>
          <ul className="space-y-2 text-sm">{badInvoices.map((i) => <li key={i.id} className="flex items-center justify-between gap-3"><span>{i.order.orderNumber} · {i.kind} · <span className="text-live">{i.errorMessage}</span></span><form action={retryInvoiceAction}><input type="hidden" name="id" value={i.id} /><Button size="sm" variant="outline">Yeniden dene</Button></form></li>)}</ul></Card>
      )}
      <form className="mb-4 flex gap-2"><input name="q" defaultValue={q} placeholder="Sipariş no, e-posta veya mağaza" className="h-10 w-80 rounded border border-line bg-surface px-3 text-sm" aria-label="Ara" /><Button variant="outline">Ara</Button></form>
      <TableWrap><thead><tr><Th>Sipariş</Th><Th>Alıcı</Th><Th>Satıcı</Th><Th>Tutar</Th><Th>Tarih</Th><Th>Durum</Th></tr></thead><tbody>
        {orders.map((o) => <tr key={o.id}><Td><Link href={`/admin/orders/${o.id}`} className="font-medium text-primary underline">{o.orderNumber}</Link></Td><Td className="text-xs">{o.buyer.email}</Td><Td>{o.seller.storeName}</Td><Td className="tnum">{formatTRY(o.buyerTotal)}</Td><Td>{formatDate(o.createdAt)}</Td><Td><Badge tone={o.status === 'DISPUTED' ? 'live' : o.status === 'COMPLETED' ? 'ok' : 'neutral'}>{ORDER_STATUS_LABEL[o.status]}</Badge></Td></tr>)}
      </tbody></TableWrap>
    </>
  );
}
