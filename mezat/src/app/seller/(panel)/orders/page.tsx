import { Button } from '@/components/ui/button';
import { Badge, Empty, PageHeader, TableWrap, Td, Th } from '@/components/ui/misc';
import { prisma } from '@/lib/db';
import { formatDate, formatTRY, ORDER_STATUS_LABEL } from '@/lib/format';
import { requireSeller } from '@/lib/rbac';
import { CARRIERS } from '@/server/shipping';
import { preparingAction } from './actions';
import { ShipForm } from './ship-form';

export const metadata = { title: 'Siparişler' };
export const dynamic = 'force-dynamic';

export default async function SellerOrders({ searchParams }: { searchParams: { s?: string } }) {
  const { seller } = await requireSeller();
  const filter = searchParams.s === 'shipped' ? ['SHIPPED', 'DELIVERED'] : searchParams.s === 'done' ? ['COMPLETED', 'REFUNDED', 'CANCELLED'] : searchParams.s === 'all' ? undefined : ['PAID', 'PREPARING', 'DISPUTED'];
  const orders = await prisma.order.findMany({
    where: { sellerId: seller.id, ...(filter ? { status: { in: filter as never[] } } : { status: { not: 'AWAITING_PAYMENT' } }) },
    orderBy: { createdAt: 'desc' }, take: 100, include: { items: true, shipment: true },
  });
  const carriers = Object.entries(CARRIERS).map(([code, name]) => ({ code, name }));
  const tab = (k: string, label: string) => <a href={`?s=${k}`} className={`rounded px-3 py-1.5 text-sm ${(searchParams.s ?? 'todo') === k ? 'bg-primary text-primary-fg' : 'hover:bg-ink/5'}`}>{label}</a>;
  return (
    <>
      <PageHeader title="Siparişler" />
      <div className="mb-4 flex gap-1">{tab('todo', 'Kargolanacak')}{tab('shipped', 'Kargoda')}{tab('done', 'Tamamlanan')}{tab('all', 'Tümü')}</div>
      {orders.length === 0 ? <Empty title="Bu görünümde sipariş yok" /> : (
        <TableWrap><thead><tr><Th>Sipariş</Th><Th>Ürün</Th><Th>Teslimat</Th><Th>Net hak ediş</Th><Th>Durum</Th><Th>İşlem</Th></tr></thead><tbody>
          {orders.map((o) => {
            const d = o.deliveryAddressSnapshot as { fullName: string; city: string; district: string; addressLine: string; phone: string };
            return (
              <tr key={o.id}>
                <Td><p className="font-medium">{o.orderNumber}</p><p className="text-xs text-muted">{formatDate(o.paidAt ?? o.createdAt)}</p></Td>
                <Td>{o.items.map((i) => <p key={i.id}>{i.titleSnapshot} × {i.quantity}</p>)}</Td>
                <Td className="text-xs">{d.fullName}<br />{d.addressLine}<br />{d.district}/{d.city} · {d.phone}</Td>
                <Td className="tnum">{formatTRY(o.sellerEarning)}<p className="text-xs text-muted">Komisyon {formatTRY(o.commissionAmount)}</p></Td>
                <Td><Badge tone={o.status === 'DISPUTED' ? 'live' : 'neutral'}>{ORDER_STATUS_LABEL[o.status]}</Badge>{o.shipByDeadline && ['PAID', 'PREPARING'].includes(o.status) && <p className="mt-1 text-xs text-warn">Son kargo: {formatDate(o.shipByDeadline)}</p>}</Td>
                <Td>
                  {['PAID', 'PREPARING'].includes(o.status) && (<div className="space-y-2">{o.status === 'PAID' && <form action={preparingAction}><input type="hidden" name="orderId" value={o.id} /><Button variant="outline" size="sm">Hazırlanıyor</Button></form>}<ShipForm orderId={o.id} carriers={carriers} /></div>)}
                  {o.shipment && <div className="text-xs"><p>{CARRIERS[o.shipment.carrier as keyof typeof CARRIERS] ?? o.shipment.carrier}: <span className="font-mono">{o.shipment.trackingNumber}</span></p><a href={o.shipment.labelUrl ?? '#'} target="_blank" rel="noopener noreferrer" className="text-primary underline">Etiketi yazdır</a></div>}
                </Td>
              </tr>
            );
          })}
        </tbody></TableWrap>
      )}
    </>
  );
}
