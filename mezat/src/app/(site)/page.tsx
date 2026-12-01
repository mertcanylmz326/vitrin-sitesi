import { AuctionCard, ProductCard } from '@/components/shop/cards';
import { LinkButton } from '@/components/ui/button';
import { Empty } from '@/components/ui/misc';
import { prisma } from '@/lib/db';

export const dynamic = 'force-dynamic';

const auctionSelect = { product: { select: { title: true, condition: true, images: { orderBy: { sortOrder: 'asc' as const }, take: 1, select: { url: true } } } } };

export default async function HomePage() {
  const [live, upcoming, buyNow] = await Promise.all([
    prisma.auction.findMany({ where: { status: 'LIVE' }, orderBy: { endsAt: 'asc' }, take: 8, include: auctionSelect }),
    prisma.auction.findMany({ where: { status: 'SCHEDULED', startsAt: { gt: new Date() } }, orderBy: { startsAt: 'asc' }, take: 4, include: auctionSelect }),
    prisma.product.findMany({ where: { status: 'ACTIVE', listingType: 'FIXED_PRICE', deletedAt: null, stock: { gt: 0 } }, orderBy: { publishedAt: 'desc' }, take: 8, include: { images: { orderBy: { sortOrder: 'asc' }, take: 1, select: { url: true } }, seller: { select: { storeName: true } } } }),
  ]);

  return (
    <div className="space-y-12">
      <section className="grid items-end gap-6 border-b border-line pb-10 md:grid-cols-[1fr_auto]">
        <div>
          <h1 className="max-w-2xl text-4xl font-bold leading-tight md:text-5xl">Bit pazarı, bu kez canlı.</h1>
          <p className="mt-3 max-w-xl text-muted">Antika, koleksiyon ve ikinci el ürünlerde gerçek zamanlı mezat. Beğendiğiniz ürünü hemen almak isterseniz sabit fiyatlı ilanlar da burada.</p>
        </div>
        <div className="flex gap-2">
          <LinkButton href="/auctions" size="lg">Mezatlara göz at</LinkButton>
          <LinkButton href="/browse?type=FIXED_PRICE" variant="outline" size="lg">Hemen al</LinkButton>
        </div>
      </section>

      <section aria-labelledby="live">
        <h2 id="live" className="mb-4 text-xl font-semibold">Şu an canlı</h2>
        {live.length === 0 ? <Empty title="Şu anda canlı mezat yok">Yaklaşan mezatlara göz atın.</Empty> : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{live.map((a) => <AuctionCard key={a.id} a={a} />)}</div>
        )}
      </section>

      {upcoming.length > 0 && (
        <section aria-labelledby="soon">
          <h2 id="soon" className="mb-4 text-xl font-semibold">Yaklaşan mezatlar</h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{upcoming.map((a) => <AuctionCard key={a.id} a={a} />)}</div>
        </section>
      )}

      <section aria-labelledby="buy">
        <h2 id="buy" className="mb-4 text-xl font-semibold">Hemen alınabilir</h2>
        {buyNow.length === 0 ? <Empty title="Henüz ilan yok" /> : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{buyNow.map((p) => <ProductCard key={p.id} p={p} />)}</div>
        )}
      </section>
    </div>
  );
}
