import Link from 'next/link';
import { Countdown } from '@/components/shop/countdown';
import { Button, LinkButton } from '@/components/ui/button';
import { Badge, Card, Empty, PageHeader, TableWrap, Td, Th } from '@/components/ui/misc';
import { prisma } from '@/lib/db';
import { formatDate, formatTRY, ORDER_STATUS_LABEL } from '@/lib/format';
import { requireUser } from '@/lib/rbac';
import { payExistingAction } from '../checkout/actions';

export const metadata = { title: 'Siparişlerim' };
export const dynamic = 'force-dynamic';

export default async function OrdersPage({ searchParams }: { searchParams: { err?: string } }) {
  const user = await requireUser();
  const [orders, wonAuctions] = await Promise.all([
    prisma.order.findMany({ where: { buyerId: user.id }, orderBy: { createdAt: 'desc' }, take: 100, include: { items: { take: 1 }, seller: { select: { storeName: true } } } }),
    prisma.auction.findMany({ where: { winnerId: user.id, status: 'ENDED_PENDING_PAYMENT', paymentDueAt: { gt: new Date() } }, include: { product: { select: { title: true } }, order: { select: { id: true } } } }),
  ]);
  const unpaid = orders.filter((o) => o.status === 'AWAITING_PAYMENT' && o.source !== 'AUCTION');
  return (
    <>
      <PageHeader title="Siparişlerim" />
      {searchParams.err && <p role="alert" className="mb-4 rounded bg-live/10 px-3 py-2 text-sm text-live">{searchParams.err}</p>}

      {wonAuctions.length > 0 && (
        <section className="mb-8" aria-labelledby="won">
          <h2 id="won" className="mb-3 text-lg font-semibold">Ödeme bekleyen mezatlar</h2>
          <div className="space-y-3">
            {wonAuctions.map((a) => (
              <Card key={a.id} className="flex flex-wrap items-center justify-between gap-3 border-ok p-4">
                <div><p className="font-medium">{a.product.title}</p><p className="text-sm text-muted">{formatTRY(a.finalPrice)} · Kalan süre: <Countdown to={a.paymentDueAt!.toISOString()} className="font-medium text-live" /></p></div>
                <LinkButton href={`/checkout?auction=${a.id}`}>Ödemeyi tamamla</LinkButton>
              </Card>
            ))}
          </div>
        </section>
      )}

      {unpaid.length > 0 && (
        <section className="mb-8" aria-labelledby="unpaid">
          <h2 id="unpaid" className="mb-3 text-lg font-semibold">Ödemesi tamamlanmamış</h2>
          {[...new Set(unpaid.map((o) => o.checkoutGroupId))].map((g) => (
            <Card key={g} className="mb-3 flex items-center justify-between p-4">
              <p className="text-sm">{unpaid.filter((o) => o.checkoutGroupId === g).length} sipariş · {formatTRY(unpaid.filter((o) => o.checkoutGroupId === g).reduce((a, o) => a + Number(o.buyerTotal), 0))}</p>
              <form action={payExistingAction}><input type="hidden" name="group" value={g ?? ''} /><Button>Ödemeye geç</Button></form>
            </Card>
          ))}
        </section>
      )}

      {orders.length === 0 ? <Empty title="Henüz siparişiniz yok"><Link href="/browse" className="text-primary underline">Ürünlere göz atın</Link></Empty> : (
        <TableWrap>
          <thead><tr><Th>Sipariş</Th><Th>Ürün</Th><Th>Satıcı</Th><Th>Tarih</Th><Th>Tutar</Th><Th>Durum</Th></tr></thead>
          <tbody>
            {orders.map((o) => (
              <tr key={o.id}>
                <Td><Link href={`/orders/${o.id}`} className="font-medium text-primary underline">{o.orderNumber}</Link></Td>
                <Td>{o.items[0]?.titleSnapshot}</Td><Td>{o.seller.storeName}</Td><Td>{formatDate(o.createdAt)}</Td>
                <Td className="tnum">{formatTRY(o.buyerTotal)}</Td><Td><Badge tone={o.status === 'COMPLETED' ? 'ok' : o.status === 'DISPUTED' ? 'live' : 'neutral'}>{ORDER_STATUS_LABEL[o.status]}</Badge></Td>
              </tr>
            ))}
          </tbody>
        </TableWrap>
      )}
    </>
  );
}
