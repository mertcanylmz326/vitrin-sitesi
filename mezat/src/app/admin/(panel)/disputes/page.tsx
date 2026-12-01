import Link from 'next/link';
import { Badge, Empty, PageHeader, TableWrap, Td, Th } from '@/components/ui/misc';
import { prisma } from '@/lib/db';
import { formatDate, formatTRY } from '@/lib/format';

export const metadata = { title: 'İhtilaflar' };
export const dynamic = 'force-dynamic';

export default async function AdminDisputes({ searchParams }: { searchParams: { s?: string } }) {
  const closed = searchParams.s === 'closed';
  const list = await prisma.dispute.findMany({
    where: { status: closed ? { in: ['RESOLVED_REFUND_FULL', 'RESOLVED_REFUND_PARTIAL', 'RESOLVED_REJECTED', 'CLOSED'] } : { in: ['OPEN', 'AWAITING_SELLER', 'AWAITING_BUYER', 'UNDER_REVIEW'] } },
    orderBy: { createdAt: closed ? 'desc' : 'asc' }, take: 100, include: { order: { select: { orderNumber: true, buyerTotal: true, seller: { select: { storeName: true } } } } },
  });
  return (
    <>
      <PageHeader title="İhtilaflar" />
      <div className="mb-4 flex gap-1"><Link href="?" className={`rounded px-3 py-1.5 text-sm ${!closed ? 'bg-primary text-primary-fg' : 'hover:bg-ink/5'}`}>Açık</Link><Link href="?s=closed" className={`rounded px-3 py-1.5 text-sm ${closed ? 'bg-primary text-primary-fg' : 'hover:bg-ink/5'}`}>Sonuçlanan</Link></div>
      {list.length === 0 ? <Empty title="Kayıt yok" /> : (
        <TableWrap><thead><tr><Th>Sipariş</Th><Th>Satıcı</Th><Th>Neden</Th><Th>Tutar</Th><Th>Açılış</Th><Th>Durum</Th></tr></thead><tbody>
          {list.map((d) => <tr key={d.id}><Td><Link href={`/admin/disputes/${d.id}`} className="font-medium text-primary underline">{d.order.orderNumber}</Link></Td><Td>{d.order.seller.storeName}</Td><Td>{d.reason}</Td><Td className="tnum">{formatTRY(d.order.buyerTotal)}</Td><Td>{formatDate(d.createdAt)}</Td><Td><Badge tone={d.status === 'UNDER_REVIEW' ? 'warn' : 'neutral'}>{d.status}</Badge></Td></tr>)}
        </tbody></TableWrap>
      )}
    </>
  );
}
