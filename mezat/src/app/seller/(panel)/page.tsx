import Link from 'next/link';
import { Badge, Card, PageHeader, Stat, TableWrap, Td, Th } from '@/components/ui/misc';
import { prisma } from '@/lib/db';
import { formatDate, formatTRY, ORDER_STATUS_LABEL } from '@/lib/format';
import { requireSeller } from '@/lib/rbac';
import { sellerBalance } from '@/server/ledger';

export const metadata = { title: 'Satıcı paneli' };
export const dynamic = 'force-dynamic';

export default async function SellerHome() {
  const { seller } = await requireSeller();
  const id = seller.id;
  const [toShip, live, scheduled, pendingProducts, escrow, balance, recent, openDisputes] = await Promise.all([
    prisma.order.findMany({ where: { sellerId: id, status: { in: ['PAID', 'PREPARING'] } }, orderBy: { shipByDeadline: 'asc' }, take: 5, select: { id: true, orderNumber: true, shipByDeadline: true } }),
    prisma.auction.count({ where: { sellerId: id, status: 'LIVE' } }),
    prisma.auction.count({ where: { sellerId: id, status: 'SCHEDULED' } }),
    prisma.product.count({ where: { sellerId: id, status: 'PENDING_REVIEW', deletedAt: null } }),
    prisma.escrowHold.aggregate({ where: { sellerId: id, status: { in: ['HELD', 'RELEASE_PENDING', 'FROZEN'] } }, _sum: { sellerAmount: true } }),
    sellerBalance(prisma, id),
    prisma.order.findMany({ where: { sellerId: id }, orderBy: { createdAt: 'desc' }, take: 6, include: { items: { take: 1 } } }),
    prisma.dispute.count({ where: { order: { sellerId: id }, status: { in: ['OPEN', 'AWAITING_SELLER', 'UNDER_REVIEW'] } } }),
  ]);
  return (
    <>
      <PageHeader title="Özet" />
      <div className="mb-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Çekilebilir bakiye" value={formatTRY(balance.toFixed(2))} hint="Serbest bırakılmış hak edişler" />
        <Stat label="Havuzda bekleyen" value={formatTRY(escrow._sum.sellerAmount ?? 0)} hint="Alıcı onayı / iade süresi bekliyor" />
        <Stat label="Kargolanacak sipariş" value={toShip.length} />
        <Stat label="Canlı / planlı mezat" value={`${live} / ${scheduled}`} />
      </div>
      {(openDisputes > 0 || pendingProducts > 0) && (
        <div className="mb-6 flex flex-wrap gap-3">
          {openDisputes > 0 && <Link href="/seller/disputes"><Badge tone="live">{openDisputes} açık itiraz yanıt bekliyor</Badge></Link>}
          {pendingProducts > 0 && <Link href="/seller/products"><Badge tone="warn">{pendingProducts} ürün onay bekliyor</Badge></Link>}
        </div>
      )}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-4">
          <h2 className="mb-3 font-medium">Kargolanması gerekenler</h2>
          {toShip.length === 0 ? <p className="text-sm text-muted">Bekleyen kargo yok.</p> : <ul className="divide-y divide-line/60 text-sm">{toShip.map((o) => <li key={o.id} className="flex justify-between py-2"><Link href="/seller/orders" className="text-primary underline">{o.orderNumber}</Link><span className="text-muted">Son: {formatDate(o.shipByDeadline)}</span></li>)}</ul>}
        </Card>
        <div>
          <h2 className="mb-3 font-medium">Son siparişler</h2>
          <TableWrap><thead><tr><Th>Sipariş</Th><Th>Ürün</Th><Th>Durum</Th></tr></thead><tbody>
            {recent.map((o) => <tr key={o.id}><Td>{o.orderNumber}</Td><Td>{o.items[0]?.titleSnapshot}</Td><Td>{ORDER_STATUS_LABEL[o.status]}</Td></tr>)}
          </tbody></TableWrap>
        </div>
      </div>
    </>
  );
}
