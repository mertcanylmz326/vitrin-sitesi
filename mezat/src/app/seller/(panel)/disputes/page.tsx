import Link from 'next/link';
import { MessageForm } from '@/app/(site)/orders/[id]/panels';
import { Badge, Card, Empty, PageHeader } from '@/components/ui/misc';
import { prisma } from '@/lib/db';
import { formatDate } from '@/lib/format';
import { requireSeller } from '@/lib/rbac';

export const metadata = { title: 'İtirazlar' };
export const dynamic = 'force-dynamic';

export default async function SellerDisputes() {
  const { seller } = await requireSeller();
  const list = await prisma.dispute.findMany({
    where: { order: { sellerId: seller.id } }, orderBy: { createdAt: 'desc' }, take: 50,
    include: { order: { select: { id: true, orderNumber: true } }, messages: { where: { isInternal: false }, orderBy: { createdAt: 'asc' }, include: { author: { select: { name: true, role: true } } } } },
  });
  const open = (s: string) => ['OPEN', 'AWAITING_SELLER', 'AWAITING_BUYER', 'UNDER_REVIEW'].includes(s);
  return (
    <>
      <PageHeader title="İtirazlar" description="Alıcı itirazı açıldığında ilgili siparişin ödemesi havuzda dondurulur. Süresinde yanıt vermek lehinize değerlendirilir." />
      {list.length === 0 ? <Empty title="İtiraz yok" /> : (
        <div className="space-y-4">{list.map((d) => (
          <Card key={d.id} className="p-4">
            <div className="mb-3 flex items-center justify-between"><p className="font-medium">{d.order.orderNumber} <span className="text-sm text-muted">· {d.reason}</span></p><Badge tone={open(d.status) ? 'warn' : 'ok'}>{d.status}</Badge></div>
            {d.responseDueAt && d.status === 'AWAITING_SELLER' && <p className="mb-2 text-sm text-warn">Yanıt için son tarih: {formatDate(d.responseDueAt)}</p>}
            <ul className="space-y-2 text-sm">{d.messages.map((m) => <li key={m.id} className="rounded bg-paper p-3"><p className="text-xs text-muted">{m.author.role === 'ADMIN' ? 'Bit Pazarı' : m.author.name} · {formatDate(m.createdAt)}</p><p className="whitespace-pre-line">{m.body}</p>{m.attachments.map((k) => <Link key={k} href={`/api/files/${k}`} target="_blank" className="mr-3 text-xs text-primary underline">Ek dosya</Link>)}</li>)}</ul>
            {d.resolution && <p className="mt-3 rounded bg-ok/10 p-3 text-sm"><b>Sonuç:</b> {d.resolution}</p>}
            {open(d.status) && <div className="mt-4 border-t border-line pt-4"><MessageForm disputeId={d.id} orderId={d.order.id} /></div>}
          </Card>
        ))}</div>
      )}
    </>
  );
}
