import { notFound } from 'next/navigation';
import { Badge, KV } from '@/components/ui/misc';
import { Button } from '@/components/ui/button';
import { prisma } from '@/lib/db';
import { CONDITION_LABEL, formatDate, formatTRY } from '@/lib/format';
import { getCurrentUser } from '@/lib/rbac';
import { toggleWatchAction } from '../../products/[slug]/actions';
import { LiveRoom } from './live-room';
import { maskName } from '@/lib/mask';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: { params: { id: string } }) {
  const a = await prisma.auction.findUnique({ where: { id: params.id }, select: { product: { select: { title: true } } } });
  return { title: a ? `Mezat: ${a.product.title}` : 'Mezat' };
}

export default async function AuctionPage({ params }: { params: { id: string } }) {
  const a = await prisma.auction.findUnique({
    where: { id: params.id },
    include: { product: { include: { images: { orderBy: { sortOrder: 'asc' } }, category: { select: { name: true } } } }, seller: { select: { storeName: true, userId: true } } },
  });
  if (!a || a.status === 'DRAFT' || a.status === 'CANCELLED') notFound();
  const user = await getCurrentUser();
  const leader = a.highestBidderId ? await prisma.user.findUnique({ where: { id: a.highestBidderId }, select: { id: true, name: true } }) : null;
  const watching = user ? !!(await prisma.auctionWatch.findUnique({ where: { userId_auctionId: { userId: user.id, auctionId: a.id } } })) : false;
  const p = a.product;
  const verifyNeeded = !!user && (!user.emailVerified || !user.phoneVerifiedAt);
  const canBid = !!user && user.role !== 'ADMIN' && user.id !== a.seller.userId;

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm text-muted">{p.category.name}</p>
          <h1 className="text-2xl font-semibold">{p.title}</h1>
        </div>
        {user && a.status === 'SCHEDULED' && (
          <form action={toggleWatchAction}><input type="hidden" name="auctionId" value={a.id} /><Button variant="outline">{watching ? 'Takibi bırak' : 'Hatırlat beni'}</Button></form>
        )}
      </div>

      <LiveRoom
        auctionId={a.id} realtimeUrl={process.env.NEXT_PUBLIC_REALTIME_URL ?? 'http://localhost:4001'} loggedIn={!!user} canBid={canBid} verifyNeeded={verifyNeeded}
        isWinner={!!user && a.winnerId === user.id} startsAt={a.startsAt.toISOString()} minIncrement={a.minIncrement.toString()} sellerName={a.seller.storeName}
        initial={{
          id: a.id, status: a.status, currentPrice: a.currentPrice.toFixed(2), bidCount: a.bidCount, endsAt: a.endsAt.toISOString(), extensionCount: a.extensionCount,
          minNextBid: (a.bidCount === 0 ? a.startingPrice : a.currentPrice.plus(a.minIncrement)).toFixed(2),
          leaderTag: leader ? maskName(leader.name, leader.id) : null, serverTime: new Date().toISOString(),
        }}
      />

      <section className="grid gap-8 border-t border-line pt-8 md:grid-cols-2">
        <div className="space-y-3">
          {p.images[0] && <img src={p.images[0].url} alt={p.title} className="w-full rounded-lg border border-line object-contain" />}
          <div className="grid grid-cols-5 gap-2">{p.images.slice(1, 6).map((i) => <img key={i.id} src={i.url} alt={i.alt ?? p.title} loading="lazy" className="aspect-square rounded border border-line object-cover" />)}</div>
        </div>
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2"><Badge tone="primary">{CONDITION_LABEL[p.condition]}</Badge>{p.isAntique && <Badge tone="warn">Antika{p.era ? ` · ${p.era}` : ''}</Badge>}</div>
          <p className="whitespace-pre-line text-sm">{p.description}</p>
          <dl>
            <KV k="Başlangıç fiyatı">{formatTRY(a.startingPrice)}</KV>
            <KV k="Minimum artış">{formatTRY(a.minIncrement)}</KV>
            <KV k="Başlangıç">{formatDate(a.startsAt)}</KV>
            <KV k="Planlanan bitiş">{formatDate(a.originalEndsAt)}</KV>
            <KV k="Rezerv fiyat">{a.reservePrice ? 'Var (gizli)' : 'Yok'}</KV>
            {p.provenance && <KV k="Geçmiş / provenans">{p.provenance}</KV>}
          </dl>
        </div>
      </section>
    </div>
  );
}
