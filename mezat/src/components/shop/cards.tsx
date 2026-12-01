import Link from 'next/link';
import { Badge } from '@/components/ui/misc';
import { CONDITION_LABEL, formatTRY } from '@/lib/format';
import { Countdown } from './countdown';

interface Img { url: string }
const Thumb = ({ img, alt }: { img?: Img; alt: string }) => (
  <div className="aspect-[4/3] overflow-hidden rounded bg-ink/5">
    {img ? <img src={img.url} alt={alt} loading="lazy" className="h-full w-full object-cover" /> : <div className="flex h-full items-center justify-center text-sm text-muted">Görsel yok</div>}
  </div>
);

export function ProductCard({ p }: { p: { slug: string; title: string; price: { toString(): string } | null; condition: string; images: Img[]; seller: { storeName: string } } }) {
  return (
    <Link href={`/products/${p.slug}`} className="group block rounded-lg border border-line bg-surface p-3 hover:border-primary">
      <Thumb img={p.images[0]} alt={p.title} />
      <div className="mt-3 space-y-1">
        <h3 className="line-clamp-2 text-sm font-medium group-hover:text-primary">{p.title}</h3>
        <p className="text-xs text-muted">{p.seller.storeName} · {CONDITION_LABEL[p.condition] ?? p.condition}</p>
        <p className="tnum text-lg font-semibold text-brass">{formatTRY(p.price)}</p>
      </div>
    </Link>
  );
}

export function AuctionCard({ a }: { a: { id: string; status: string; startsAt: Date; endsAt: Date; currentPrice: { toString(): string }; bidCount: number; product: { title: string; condition: string; images: Img[] } } }) {
  const live = a.status === 'LIVE';
  return (
    <Link href={`/auctions/${a.id}`} className="group block rounded-lg border border-line bg-surface p-3 hover:border-primary">
      <div className="relative">
        <Thumb img={a.product.images[0]} alt={a.product.title} />
        <span className="absolute left-2 top-2">{live ? <Badge tone="live">Canlı</Badge> : <Badge tone="primary">Yakında</Badge>}</span>
      </div>
      <div className="mt-3 space-y-1">
        <h3 className="line-clamp-2 text-sm font-medium group-hover:text-primary">{a.product.title}</h3>
        <div className="flex items-baseline justify-between">
          <p className="tnum text-lg font-semibold text-brass">{formatTRY(a.currentPrice)}</p>
          <p className="text-xs text-muted">{a.bidCount} teklif</p>
        </div>
        <p className="text-xs text-muted">{live ? 'Kalan' : 'Başlangıca'}: <Countdown to={(live ? a.endsAt : a.startsAt).toISOString()} className="font-medium text-ink" /></p>
      </div>
    </Link>
  );
}
