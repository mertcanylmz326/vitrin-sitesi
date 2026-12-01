import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Badge, Card, KV, PageHeader, TableWrap, Td, Th } from '@/components/ui/misc';
import { prisma } from '@/lib/db';
import { formatDate, formatTRY, ORDER_STATUS_LABEL } from '@/lib/format';
import { RefundForm, ShipmentEventForm } from '../../forms';

export const dynamic = 'force-dynamic';

export default async function AdminOrder({ params }: { params: { id: string } }) {
  const o = await prisma.order.findUnique({
    where: { id: params.id },
    include: { items: true, buyer: { select: { email: true, phone: true } }, seller: { select: { storeName: true, id: true } }, payments: true, escrow: true, shipment: { include: { events: { orderBy: { occurredAt: 'desc' } } } }, invoices: true, disputes: { select: { id: true, status: true } }, ledger: { orderBy: { createdAt: 'asc' } } },
  });
  if (!o) notFound();
  const refundable = o.payments.some((p) => ['SUCCEEDED', 'PARTIALLY_REFUNDED'].includes(p.status)) && o.escrow && o.escrow.status !== 'RELEASED' && o.escrow.status !== 'REFUNDED';
  return (
    <>
      <PageHeader title={`Sipariş ${o.orderNumber}`} description={`${o.buyer.email} → ${o.seller.storeName}`} actions={<Badge tone="primary">{ORDER_STATUS_LABEL[o.status]}</Badge>} />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="p-4"><h2 className="mb-2 font-medium">Tutar kırılımı</h2><dl>
          <KV k="Ürün (KDV hariç)">{formatTRY(o.subtotal)}</KV><KV k="Ürün KDV">{formatTRY(o.vatTotal)}</KV><KV k="Kargo (alıcıdan)">{formatTRY(o.shippingFee)}</KV><KV k={<b>Alıcının ödediği</b>}><b>{formatTRY(o.buyerTotal)}</b></KV>
          <KV k="Komisyon">{formatTRY(o.commissionAmount)}</KV><KV k="Hizmet bedeli">{formatTRY(o.serviceFeeAmount)}</KV><KV k="Komisyon/hizmet KDV">{formatTRY(o.feesVatAmount)}</KV><KV k="Kargo kesintisi">{formatTRY(o.shippingDeduction)}</KV><KV k={<b>Satıcı hak edişi</b>}><b>{formatTRY(o.sellerEarning)}</b></KV>
        </dl></Card>
        <Card className="p-4"><h2 className="mb-2 font-medium">Ödeme ve havuz</h2><dl>
          {o.payments.map((p) => <KV key={p.id} k={`Ödeme (${p.provider})`}>{p.status} · {formatTRY(p.amount)}{Number(p.refundedAmount) > 0 && ` · iade ${formatTRY(p.refundedAmount)}`}</KV>)}
          {o.escrow && <><KV k="Havuz durumu">{o.escrow.status}</KV><KV k="Serbest bırakma uygunluğu">{formatDate(o.escrow.releaseEligibleAt)}</KV><KV k="Satıcıya aktarılacak">{formatTRY(o.escrow.sellerAmount)}</KV></>}
          {o.disputes.map((d) => <KV key={d.id} k="İhtilaf"><Link href={`/admin/disputes/${d.id}`} className="text-primary underline">{d.status}</Link></KV>)}
        </dl></Card>
        {o.shipment && (
          <Card className="space-y-3 p-4"><h2 className="font-medium">Kargo</h2><p className="text-sm">{o.shipment.carrier} · <span className="font-mono">{o.shipment.trackingNumber}</span> · {o.shipment.status}</p>
            <ul className="text-xs text-muted">{o.shipment.events.map((e) => <li key={e.id}>{formatDate(e.occurredAt)} — {e.description ?? e.status}</li>)}</ul>
            {o.shipment.trackingNumber && <ShipmentEventForm id={o.id} tracking={o.shipment.trackingNumber} />}</Card>
        )}
        {refundable && <Card className="p-4"><h2 className="mb-2 font-medium">İade / iptal</h2><RefundForm id={o.id} /></Card>}
      </div>
      <h2 className="mb-2 mt-8 font-medium">Faturalar</h2>
      <TableWrap><thead><tr><Th>Tür</Th><Th>No</Th><Th>Durum</Th><Th>Tutar</Th><Th></Th></tr></thead><tbody>
        {o.invoices.map((i) => <tr key={i.id}><Td>{i.kind}</Td><Td className="font-mono text-xs">{i.invoiceNumber ?? '-'}</Td><Td><Badge tone={i.status === 'ERROR' ? 'live' : 'neutral'}>{i.status}</Badge></Td><Td className="tnum">{formatTRY(i.total)}</Td><Td>{i.pdfKey && <Link href={`/api/files/${i.pdfKey}`} target="_blank" className="text-primary underline">Aç</Link>}</Td></tr>)}
        {o.invoices.length === 0 && <tr><Td colSpan={5} className="text-center text-muted">Henüz fatura yok.</Td></tr>}
      </tbody></TableWrap>
      <h2 className="mb-2 mt-8 font-medium">Satıcı cari hareketleri</h2>
      <TableWrap><thead><tr><Th>Tarih</Th><Th>Açıklama</Th><Th className="text-right">Tutar</Th></tr></thead><tbody>
        {o.ledger.map((l) => <tr key={l.id}><Td>{formatDate(l.createdAt)}</Td><Td>{l.description}</Td><Td className="tnum text-right">{formatTRY(l.amount)}</Td></tr>)}
        {o.ledger.length === 0 && <tr><Td colSpan={3} className="text-center text-muted">Hak ediş henüz serbest bırakılmadı.</Td></tr>}
      </tbody></TableWrap>
    </>
  );
}
