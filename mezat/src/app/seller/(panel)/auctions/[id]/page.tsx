import { notFound } from 'next/navigation';
import { ConfirmForm } from '@/components/ui/action-form';
import { Button } from '@/components/ui/button';
import { Badge, Card, KV, PageHeader } from '@/components/ui/misc';
import { prisma } from '@/lib/db';
import { formatDate, formatTRY } from '@/lib/format';
import { requireSeller } from '@/lib/rbac';
import { maskName } from '@/lib/mask';
import { cancelAuctionAction } from '../actions';
import { SellerLiveControl } from './control';
import { StreamForm } from './stream-form';

export const dynamic = 'force-dynamic';

export default async function SellerAuctionPage({ params }: { params: { id: string } }) {
  const { seller } = await requireSeller();
  const a = await prisma.auction.findFirst({ where: { id: params.id, sellerId: seller.id }, include: { product: { select: { title: true } }, order: { select: { orderNumber: true, status: true } } } });
  if (!a) notFound();
  const leader = a.highestBidderId ? await prisma.user.findUnique({ where: { id: a.highestBidderId }, select: { id: true, name: true } }) : null;
  const canCancel = ['SCHEDULED', 'LIVE'].includes(a.status) && a.bidCount === 0;
  return (
    <>
      <PageHeader title={a.product.title} description="Mezat kontrol ekranı" actions={<Badge tone={a.status === 'LIVE' ? 'live' : 'neutral'}>{a.status}</Badge>} />
      <SellerLiveControl
        auctionId={a.id} realtimeUrl={process.env.NEXT_PUBLIC_REALTIME_URL ?? 'http://localhost:4001'}
        initial={{ id: a.id, status: a.status, currentPrice: a.currentPrice.toFixed(2), minNextBid: '', bidCount: a.bidCount, endsAt: a.endsAt.toISOString(), extensionCount: a.extensionCount, leaderTag: leader ? maskName(leader.name, leader.id) : null, serverTime: new Date().toISOString() }}
      />
      <div className="mt-6 grid gap-6 md:grid-cols-2">
        <Card className="p-4"><dl>
          <KV k="Başlangıç fiyatı">{formatTRY(a.startingPrice)}</KV><KV k="Minimum artış">{formatTRY(a.minIncrement)}</KV><KV k="Rezerv fiyat">{a.reservePrice ? formatTRY(a.reservePrice) : 'Yok'}</KV>
          <KV k="Başlangıç">{formatDate(a.startsAt)}</KV><KV k="Bitiş">{formatDate(a.endsAt)}</KV>
          {a.finalPrice && <KV k="Kapanış fiyatı">{formatTRY(a.finalPrice)}</KV>}{a.paymentDueAt && <KV k="Alıcı ödeme süresi">{formatDate(a.paymentDueAt)}</KV>}
          {a.order && <KV k="Sipariş">{a.order.orderNumber}</KV>}
        </dl></Card>
        <div className="space-y-4">
          {['SCHEDULED', 'LIVE'].includes(a.status) && <Card className="p-4"><StreamForm id={a.id} url={a.streamUrl ?? ''} /></Card>}
          {a.streamUrl && <p className="text-sm">Yayın: <a href={a.streamUrl} target="_blank" rel="noopener noreferrer" className="text-primary underline">{a.streamUrl}</a></p>}
          {canCancel ? <ConfirmForm action={cancelAuctionAction} confirm="Mezat iptal edilsin mi?"><input type="hidden" name="id" value={a.id} /><Button variant="danger">Mezatı iptal et</Button></ConfirmForm> : ['SCHEDULED', 'LIVE'].includes(a.status) && <p className="text-xs text-muted">Teklif gelen mezat iptal edilemez.</p>}
        </div>
      </div>
    </>
  );
}
