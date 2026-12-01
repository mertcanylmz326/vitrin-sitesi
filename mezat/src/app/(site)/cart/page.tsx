import Link from 'next/link';
import { revalidatePath } from 'next/cache';
import { Button, LinkButton } from '@/components/ui/button';
import { Card, Empty, PageHeader } from '@/components/ui/misc';
import { prisma } from '@/lib/db';
import { formatTRY } from '@/lib/format';
import { requireUser } from '@/lib/rbac';
import { getSettings } from '@/server/settings';

export const metadata = { title: 'Sepetim' };
export const dynamic = 'force-dynamic';

async function removeAction(fd: FormData) {
  'use server';
  const user = await requireUser();
  await prisma.cartItem.deleteMany({ where: { id: String(fd.get('id') ?? ''), userId: user.id } });
  revalidatePath('/cart');
}

export default async function CartPage() {
  const user = await requireUser();
  const [items, s] = await Promise.all([
    prisma.cartItem.findMany({ where: { userId: user.id }, include: { product: { include: { seller: { select: { id: true, storeName: true } }, images: { orderBy: { sortOrder: 'asc' }, take: 1 } } } } }),
    getSettings(),
  ]);
  const bySeller = new Map<string, typeof items>();
  for (const i of items) bySeller.set(i.product.seller.id, [...(bySeller.get(i.product.seller.id) ?? []), i]);
  let total = 0;
  const groups = [...bySeller.values()].map((g) => {
    const gross = g.reduce((a, i) => a + Number(i.product.price ?? 0) * i.quantity, 0);
    const ship = gross >= s.freeShippingThreshold ? 0 : s.shippingFlatFee;
    total += gross + ship;
    return { g, gross, ship };
  });

  return (
    <>
      <PageHeader title="Sepetim" />
      {items.length === 0 ? <Empty title="Sepetiniz boş"><Link href="/browse" className="text-primary underline">Ürünlere göz atın</Link></Empty> : (
        <div className="grid gap-6 lg:grid-cols-[1fr_20rem]">
          <div className="space-y-4">
            {groups.map(({ g, gross, ship }) => (
              <Card key={g[0]!.product.seller.id} className="p-4">
                <p className="mb-3 text-sm text-muted">Satıcı: {g[0]!.product.seller.storeName}</p>
                {g.map((i) => (
                  <div key={i.id} className="flex items-center gap-4 border-t border-line/60 py-3 first:border-0">
                    {i.product.images[0] ? <img src={i.product.images[0].url} alt="" className="h-16 w-16 rounded object-cover" /> : <div className="h-16 w-16 rounded bg-ink/5" />}
                    <div className="flex-1"><Link href={`/products/${i.product.slug}`} className="font-medium hover:text-primary">{i.product.title}</Link></div>
                    <p className="tnum font-medium">{formatTRY(i.product.price)}</p>
                    <form action={removeAction}><input type="hidden" name="id" value={i.id} /><Button variant="ghost" size="sm">Kaldır</Button></form>
                  </div>
                ))}
                <p className="mt-2 border-t border-line pt-2 text-right text-sm text-muted">Kargo: {ship === 0 ? 'Ücretsiz' : formatTRY(ship)} · Ara toplam {formatTRY(gross)}</p>
              </Card>
            ))}
          </div>
          <Card className="h-fit p-4">
            <p className="text-sm text-muted">Ödenecek toplam (KDV dahil)</p>
            <p className="tnum mb-4 text-3xl font-bold">{formatTRY(total)}</p>
            <LinkButton href="/checkout" size="lg" className="w-full">Alışverişi tamamla</LinkButton>
            <p className="mt-3 text-xs text-muted">Farklı satıcıların ürünleri ayrı siparişler olarak kargolanır.</p>
          </Card>
        </div>
      )}
    </>
  );
}
