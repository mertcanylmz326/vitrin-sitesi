import { notFound } from 'next/navigation';
import Link from 'next/link';
import { Badge, Card, KV } from '@/components/ui/misc';
import { Button, LinkButton } from '@/components/ui/button';
import { prisma } from '@/lib/db';
import { CONDITION_LABEL, formatTRY } from '@/lib/format';
import { getCurrentUser } from '@/lib/rbac';
import { addToCartAction } from './actions';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: { params: { slug: string } }) {
  const p = await prisma.product.findUnique({ where: { slug: params.slug }, select: { title: true } });
  return { title: p?.title ?? 'Ürün' };
}

export default async function ProductPage({ params }: { params: { slug: string } }) {
  const p = await prisma.product.findUnique({
    where: { slug: params.slug },
    include: {
      images: { orderBy: { sortOrder: 'asc' } }, seller: { select: { storeName: true, slug: true, userId: true } }, category: { select: { name: true } },
      auctions: { where: { status: { in: ['LIVE', 'SCHEDULED'] } }, orderBy: { startsAt: 'asc' }, take: 1 },
    },
  });
  if (!p || p.deletedAt || !['ACTIVE', 'APPROVED'].includes(p.status)) notFound();
  const user = await getCurrentUser();
  const auction = p.auctions[0];
  const own = user?.id === p.seller.userId;

  return (
    <div className="grid gap-8 md:grid-cols-[1.2fr_1fr]">
      <div className="space-y-3">
        <div className="aspect-[4/3] overflow-hidden rounded-lg border border-line bg-ink/5">
          {p.images[0] ? <img src={p.images[0].url} alt={p.title} className="h-full w-full object-contain" /> : <div className="flex h-full items-center justify-center text-muted">Görsel yok</div>}
        </div>
        {p.images.length > 1 && (
          <div className="grid grid-cols-5 gap-2">
            {p.images.slice(1, 6).map((i) => <img key={i.id} src={i.url} alt={i.alt ?? p.title} loading="lazy" className="aspect-square rounded border border-line object-cover" />)}
          </div>
        )}
      </div>
      <div className="space-y-5">
        <div>
          <p className="text-sm text-muted">{p.category.name}</p>
          <h1 className="mt-1 text-2xl font-semibold">{p.title}</h1>
          <p className="mt-1 text-sm text-muted">Satıcı: {p.seller.storeName}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Badge tone="primary">{CONDITION_LABEL[p.condition]}</Badge>
          {p.isAntique && <Badge tone="warn">Antika{p.era ? ` · ${p.era}` : ''}</Badge>}
        </div>

        {p.listingType === 'FIXED_PRICE' ? (
          <Card className="p-4">
            <p className="tnum text-3xl font-bold text-brass">{formatTRY(p.price)}</p>
            <p className="mb-4 text-xs text-muted">KDV dahil · {p.stock} adet stokta</p>
            {own ? <p className="text-sm text-muted">Bu sizin ilanınız.</p> : user ? (
              <form action={addToCartAction}><input type="hidden" name="productId" value={p.id} /><Button size="lg" className="w-full">Sepete ekle</Button></form>
            ) : <LinkButton href={`/login?next=/products/${p.slug}`} size="lg" className="w-full">Giriş yapıp satın al</LinkButton>}
          </Card>
        ) : (
          <Card className="p-4">
            {auction ? (
              <>
                <p className="text-sm text-muted">{auction.status === 'LIVE' ? 'Mezat şu an canlı' : 'Mezat yakında başlıyor'}</p>
                <p className="tnum text-3xl font-bold text-brass">{formatTRY(auction.currentPrice)}</p>
                <LinkButton href={`/auctions/${auction.id}`} variant="live" size="lg" className="mt-4 w-full">Mezata katıl</LinkButton>
              </>
            ) : <p className="text-sm text-muted">Bu ürün için planlanmış mezat yok.</p>}
          </Card>
        )}

        <dl>
          {p.originCountry && <KV k="Menşe">{p.originCountry}</KV>}
          {p.provenance && <KV k="Geçmiş / provenans">{p.provenance}</KV>}
          {p.authenticityNote && <KV k="Orijinallik notu">{p.authenticityNote}</KV>}
        </dl>
        <div>
          <h2 className="mb-1 font-medium">Açıklama</h2>
          <p className="whitespace-pre-line text-sm text-ink/90">{p.description}</p>
        </div>
        <p className="text-xs text-muted">Ürün hakkında bir sorun mu var? Sipariş sonrası <Link href="/orders" className="underline">siparişlerim</Link> sayfasından itiraz açabilirsiniz.</p>
      </div>
    </div>
  );
}
