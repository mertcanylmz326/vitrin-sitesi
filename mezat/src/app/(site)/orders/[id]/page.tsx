import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Badge, Card, KV } from '@/components/ui/misc';
import { Button } from '@/components/ui/button';
import { prisma } from '@/lib/db';
import { formatDate, formatTRY, ORDER_STATUS_LABEL } from '@/lib/format';
import { requireUser } from '@/lib/rbac';
import { CARRIERS, type CarrierCode } from '@/server/shipping';
import { payExistingAction } from '../../checkout/actions';
import { ConfirmPanel, DisputePanel, MessageForm } from './panels';

export const dynamic = 'force-dynamic';

export default async function OrderPage({ params }: { params: { id: string } }) {
  const user = await requireUser();
  const o = await prisma.order.findFirst({
    where: { id: params.id, buyerId: user.id },
    include: {
      items: true, seller: { select: { storeName: true } }, shipment: { include: { events: { orderBy: { occurredAt: 'desc' } } } }, escrow: { select: { status: true } },
      invoices: { where: { kind: { in: ['SALES_TO_BUYER', 'CREDIT_NOTE'] }, pdfKey: { not: null } }, select: { id: true, kind: true, invoiceNumber: true, pdfKey: true } },
      disputes: { orderBy: { createdAt: 'desc' }, include: { messages: { where: { isInternal: false }, orderBy: { createdAt: 'asc' }, include: { author: { select: { name: true, role: true } } } } } },
    },
  });
  if (!o) notFound();
  const d = o.deliveryAddressSnapshot as { fullName: string; city: string; district: string; addressLine: string };
  const openDispute = o.disputes.find((x) => ['OPEN', 'AWAITING_SELLER', 'AWAITING_BUYER', 'UNDER_REVIEW'].includes(x.status));
  const canDispute = !openDispute && ['PAID', 'PREPARING', 'SHIPPED', 'DELIVERED', 'COMPLETED'].includes(o.status) && !!o.escrow && ['HELD', 'RELEASE_PENDING'].includes(o.escrow.status);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h1 className="text-2xl font-semibold">Sipariş {o.orderNumber}</h1><p className="text-sm text-muted">{formatDate(o.createdAt)} · Satıcı: {o.seller.storeName}</p></div>
        <Badge tone={o.status === 'COMPLETED' ? 'ok' : o.status === 'DISPUTED' ? 'live' : 'primary'}>{ORDER_STATUS_LABEL[o.status]}</Badge>
      </div>

      {o.status === 'AWAITING_PAYMENT' && (
        <Card className="flex items-center justify-between border-warn p-4">
          <p className="text-sm">Ödeme bekleniyor. Son ödeme: {formatDate(o.paymentDueAt)}</p>
          <form action={payExistingAction}><input type="hidden" name="group" value={o.checkoutGroupId ?? ''} /><Button>Ödemeye geç</Button></form>
        </Card>
      )}

      <div className="grid gap-6 md:grid-cols-2">
        <Card className="p-4">
          <h2 className="mb-2 font-medium">Ürünler</h2>
          {o.items.map((i) => <KV key={i.id} k={`${i.titleSnapshot} × ${i.quantity}`}>{formatTRY(i.lineTotal)}</KV>)}
          <KV k="Kargo">{formatTRY(o.shippingFee)}</KV>
          <KV k={<b>Toplam (KDV dahil)</b>}><b>{formatTRY(o.buyerTotal)}</b></KV>
        </Card>
        <Card className="p-4">
          <h2 className="mb-2 font-medium">Teslimat</h2>
          <p className="text-sm">{d.fullName}<br />{d.addressLine}<br />{d.district} / {d.city}</p>
          {o.shipment && (
            <div className="mt-4 border-t border-line pt-3 text-sm">
              <p><b>{CARRIERS[o.shipment.carrier as CarrierCode] ?? o.shipment.carrier}</b> · Takip no: <span className="font-mono">{o.shipment.trackingNumber}</span></p>
              <ul className="mt-2 space-y-1 text-muted">{o.shipment.events.map((e) => <li key={e.id}>{formatDate(e.occurredAt)} — {e.description ?? e.status}</li>)}</ul>
            </div>
          )}
        </Card>
      </div>

      {o.invoices.length > 0 && (
        <Card className="p-4"><h2 className="mb-2 font-medium">Faturalar</h2>
          <ul className="text-sm">{o.invoices.map((i) => <li key={i.id}><Link className="text-primary underline" href={`/api/files/${i.pdfKey}`} target="_blank">{i.kind === 'CREDIT_NOTE' ? 'İade faturası' : 'Satış faturası'} {i.invoiceNumber}</Link></li>)}</ul>
        </Card>
      )}

      {(o.status === 'SHIPPED' || o.status === 'DELIVERED') && !openDispute && <Card className="p-4"><h2 className="mb-3 font-medium">Teslimi onayla</h2><ConfirmPanel orderId={o.id} /></Card>}

      {o.disputes.map((x) => (
        <Card key={x.id} className="p-4">
          <div className="mb-3 flex items-center justify-between"><h2 className="font-medium">İtiraz / iade talebi</h2><Badge tone={x.status.startsWith('RESOLVED') ? 'ok' : 'warn'}>{x.status === 'AWAITING_SELLER' ? 'Satıcı yanıtı bekleniyor' : x.status === 'UNDER_REVIEW' ? 'İnceleniyor' : x.status === 'AWAITING_BUYER' ? 'Sizden bilgi bekleniyor' : x.status.startsWith('RESOLVED') ? 'Sonuçlandı' : x.status}</Badge></div>
          <ul className="space-y-3 text-sm">{x.messages.map((m) => (
            <li key={m.id} className="rounded bg-paper p-3"><p className="text-xs text-muted">{m.author.role === 'ADMIN' ? 'Bit Pazarı' : m.author.name} · {formatDate(m.createdAt)}</p><p className="whitespace-pre-line">{m.body}</p>
              {m.attachments.map((k) => <Link key={k} href={`/api/files/${k}`} target="_blank" className="mr-3 text-xs text-primary underline">Ek dosya</Link>)}</li>
          ))}</ul>
          {x.resolution && <p className="mt-3 rounded bg-ok/10 p-3 text-sm"><b>Sonuç:</b> {x.resolution}</p>}
          {openDispute?.id === x.id && <div className="mt-4 border-t border-line pt-4"><MessageForm disputeId={x.id} orderId={o.id} /></div>}
        </Card>
      ))}

      {canDispute && <Card className="p-4"><h2 className="mb-3 font-medium">Sorun mu var?</h2><DisputePanel orderId={o.id} /></Card>}
    </div>
  );
}
