import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { ConfirmForm } from '@/components/ui/action-form';
import { Badge, Empty, PageHeader, Stat, TableWrap, Td, Th } from '@/components/ui/misc';
import { prisma } from '@/lib/db';
import { formatDate, formatTRY } from '@/lib/format';
import { releaseEscrowAction } from '../actions';

export const metadata = { title: 'Havuz (escrow)' };
export const dynamic = 'force-dynamic';

export default async function EscrowPage({ searchParams }: { searchParams: { s?: string } }) {
  const status = (searchParams.s ?? 'RELEASE_PENDING') as 'RELEASE_PENDING' | 'HELD' | 'FROZEN' | 'RELEASED';
  const [list, sums] = await Promise.all([
    prisma.escrowHold.findMany({ where: { status }, orderBy: { heldAt: 'asc' }, take: 100, include: { order: { select: { id: true, orderNumber: true, status: true, seller: { select: { storeName: true } } } } } }),
    prisma.escrowHold.groupBy({ by: ['status'], _sum: { heldAmount: true, sellerAmount: true }, _count: true }),
  ]);
  const sum = (s: string) => sums.find((x) => x.status === s);
  return (
    <>
      <PageHeader title="Havuz (escrow)" description="Alıcı ödemeleri teslim onayı ve iade süresi bitene kadar burada bekler. Serbest bırakma satıcının cari hesabına yazılır ve komisyon faturasını tetikler." />
      <div className="mb-6 grid gap-4 sm:grid-cols-4">{(['RELEASE_PENDING', 'HELD', 'FROZEN', 'RELEASED'] as const).map((k) => <Link key={k} href={`?s=${k}`}><Stat label={{ RELEASE_PENDING: 'Onay bekleyen', HELD: 'Bekleyen', FROZEN: 'İhtilafta dondurulmuş', RELEASED: 'Serbest bırakılan' }[k]} value={formatTRY(sum(k)?._sum.heldAmount ?? 0)} hint={`${sum(k)?._count ?? 0} kayıt`} /></Link>)}</div>
      {list.length === 0 ? <Empty title="Bu durumda kayıt yok" /> : (
        <TableWrap><thead><tr><Th>Sipariş</Th><Th>Satıcı</Th><Th>Toplam</Th><Th>Satıcı payı</Th><Th>Uygunluk</Th><Th>Sipariş durumu</Th><Th></Th></tr></thead><tbody>
          {list.map((e) => <tr key={e.id}><Td><Link href={`/admin/orders/${e.order.id}`} className="text-primary underline">{e.order.orderNumber}</Link></Td><Td>{e.order.seller.storeName}</Td><Td className="tnum">{formatTRY(e.heldAmount)}</Td><Td className="tnum">{formatTRY(e.sellerAmount)}</Td><Td>{formatDate(e.releaseEligibleAt)}</Td><Td><Badge>{e.order.status}</Badge></Td>
            <Td>{['HELD', 'RELEASE_PENDING'].includes(e.status) && e.order.status === 'COMPLETED' && <ConfirmForm action={releaseEscrowAction} confirm={`${formatTRY(e.sellerAmount)} satıcıya serbest bırakılsın mı?`}><input type="hidden" name="orderId" value={e.order.id} /><Button size="sm">Serbest bırak</Button></ConfirmForm>}</Td></tr>)}
        </tbody></TableWrap>
      )}
    </>
  );
}
