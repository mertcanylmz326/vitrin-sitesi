import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Badge, Card, KV, PageHeader } from '@/components/ui/misc';
import { prisma } from '@/lib/db';
import { formatDate, formatTRY } from '@/lib/format';
import { DisputeNoteForm, ResolveForm } from '../../forms';

export const dynamic = 'force-dynamic';

export default async function AdminDispute({ params }: { params: { id: string } }) {
  const d = await prisma.dispute.findUnique({
    where: { id: params.id },
    include: { order: { include: { items: true, seller: { select: { storeName: true } }, buyer: { select: { email: true } }, escrow: true, shipment: true } }, messages: { orderBy: { createdAt: 'asc' }, include: { author: { select: { name: true, role: true } } } } },
  });
  if (!d) notFound();
  const open = ['OPEN', 'AWAITING_SELLER', 'AWAITING_BUYER', 'UNDER_REVIEW'].includes(d.status);
  return (
    <>
      <PageHeader title={`İhtilaf · ${d.order.orderNumber}`} description={`${d.order.buyer.email} ↔ ${d.order.seller.storeName}`} actions={<Badge tone="warn">{d.status}</Badge>} />
      <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
        <div className="space-y-4">
          <Card className="p-4"><dl><KV k="Neden">{d.reason}</KV><KV k="Talep edilen iade">{d.requestedRefundAmount ? formatTRY(d.requestedRefundAmount) : 'Tam iade'}</KV><KV k="Sipariş toplamı">{formatTRY(d.order.buyerTotal)}</KV><KV k="Havuz">{d.order.escrow?.status}</KV><KV k="Satıcı yanıt süresi">{formatDate(d.responseDueAt)}</KV>
            {d.order.shipment && <KV k="Kargo">{d.order.shipment.trackingNumber} · {d.order.shipment.status}</KV>}</dl>
            <p className="mt-2 text-sm"><Link href={`/admin/orders/${d.order.id}`} className="text-primary underline">Siparişe git</Link></p></Card>
          <Card className="p-4"><h2 className="mb-3 font-medium">Yazışma</h2>
            <ul className="space-y-3 text-sm">{d.messages.map((m) => (
              <li key={m.id} className={`rounded p-3 ${m.isInternal ? 'bg-warn/10' : 'bg-paper'}`}><p className="text-xs text-muted">{m.author.role === 'ADMIN' ? 'Yönetici' : m.author.role === 'SELLER' ? 'Satıcı' : 'Alıcı'} · {m.author.name} · {formatDate(m.createdAt)}{m.isInternal && ' · İÇ NOT'}</p><p className="whitespace-pre-line">{m.body}</p>
                {m.attachments.map((k) => <Link key={k} href={`/api/files/${k}`} target="_blank" className="mr-3 text-xs text-primary underline">Ek dosya</Link>)}</li>
            ))}</ul></Card>
          {d.resolution && <Card className="border-ok p-4 text-sm"><b>Sonuç:</b> {d.resolution}</Card>}
        </div>
        {open && (
          <div className="space-y-4"><Card className="p-4"><h2 className="mb-3 font-medium">Mesaj / not</h2><DisputeNoteForm id={d.id} /></Card>
            <Card className="p-4"><h2 className="mb-3 font-medium">Karar</h2><ResolveForm id={d.id} total={d.order.buyerTotal.toString()} /></Card></div>
        )}
      </div>
    </>
  );
}
