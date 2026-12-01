import { AuctionCard } from '@/components/shop/cards';
import { Empty, PageHeader } from '@/components/ui/misc';
import { prisma } from '@/lib/db';

export const metadata = { title: 'Mezatlar' };
export const dynamic = 'force-dynamic';

export default async function AuctionsPage() {
  const include = { product: { select: { title: true, condition: true, images: { orderBy: { sortOrder: 'asc' as const }, take: 1, select: { url: true } } } } };
  const [live, upcoming] = await Promise.all([
    prisma.auction.findMany({ where: { status: 'LIVE' }, orderBy: { endsAt: 'asc' }, take: 48, include }),
    prisma.auction.findMany({ where: { status: 'SCHEDULED', startsAt: { gt: new Date() } }, orderBy: { startsAt: 'asc' }, take: 48, include }),
  ]);
  return (
    <div className="space-y-10">
      <PageHeader title="Mezatlar" description="Süre bitmeden son 10 saniyede gelen teklif mezatı 15 saniye uzatır." />
      <section aria-labelledby="l"><h2 id="l" className="mb-4 text-xl font-semibold">Şu an canlı</h2>
        {live.length === 0 ? <Empty title="Canlı mezat yok" /> : <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{live.map((a) => <AuctionCard key={a.id} a={a} />)}</div>}
      </section>
      <section aria-labelledby="u"><h2 id="u" className="mb-4 text-xl font-semibold">Yaklaşan</h2>
        {upcoming.length === 0 ? <Empty title="Planlanmış mezat yok" /> : <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{upcoming.map((a) => <AuctionCard key={a.id} a={a} />)}</div>}
      </section>
    </div>
  );
}
