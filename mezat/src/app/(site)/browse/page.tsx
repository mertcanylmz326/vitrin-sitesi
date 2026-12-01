import { Prisma, ProductCondition } from '@prisma/client';
import { ProductCard } from '@/components/shop/cards';
import { Button } from '@/components/ui/button';
import { Empty, PageHeader } from '@/components/ui/misc';
import { Input, Select } from '@/components/ui/inputs';
import { prisma } from '@/lib/db';
import { CONDITION_LABEL } from '@/lib/format';

export const metadata = { title: 'Keşfet' };
export const dynamic = 'force-dynamic';

export default async function BrowsePage({ searchParams }: { searchParams: { q?: string; category?: string; condition?: string; type?: string; sort?: string } }) {
  const q = searchParams.q?.trim().slice(0, 80);
  const where: Prisma.ProductWhereInput = { status: 'ACTIVE', deletedAt: null, listingType: 'FIXED_PRICE', stock: { gt: 0 } };
  if (q) where.OR = [{ title: { contains: q, mode: 'insensitive' } }, { description: { contains: q, mode: 'insensitive' } }];
  if (searchParams.category) where.category = { OR: [{ slug: searchParams.category }, { parent: { slug: searchParams.category } }] };
  if (searchParams.condition && searchParams.condition in ProductCondition) where.condition = searchParams.condition as ProductCondition;
  const orderBy: Prisma.ProductOrderByWithRelationInput = searchParams.sort === 'price_asc' ? { price: 'asc' } : searchParams.sort === 'price_desc' ? { price: 'desc' } : { publishedAt: 'desc' };

  const [products, categories] = await Promise.all([
    prisma.product.findMany({ where, orderBy, take: 48, include: { images: { orderBy: { sortOrder: 'asc' }, take: 1, select: { url: true } }, seller: { select: { storeName: true } } } }),
    prisma.category.findMany({ where: { isActive: true, parentId: null }, orderBy: { sortOrder: 'asc' }, select: { slug: true, name: true } }),
  ]);

  return (
    <>
      <PageHeader title="Keşfet" description="Sabit fiyatlı ilanlar. Mezatlar için Mezatlar sayfasına bakın." />
      <form className="mb-6 grid gap-3 rounded-lg border border-line bg-surface p-4 sm:grid-cols-[1fr_12rem_10rem_10rem_auto]">
        <Input name="q" defaultValue={q} placeholder="Ürün ara" aria-label="Ürün ara" />
        <Select name="category" defaultValue={searchParams.category ?? ''} aria-label="Kategori">
          <option value="">Tüm kategoriler</option>
          {categories.map((c) => <option key={c.slug} value={c.slug}>{c.name}</option>)}
        </Select>
        <Select name="condition" defaultValue={searchParams.condition ?? ''} aria-label="Durum">
          <option value="">Her durum</option>
          {Object.entries(CONDITION_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </Select>
        <Select name="sort" defaultValue={searchParams.sort ?? ''} aria-label="Sıralama">
          <option value="">En yeni</option><option value="price_asc">Fiyat: artan</option><option value="price_desc">Fiyat: azalan</option>
        </Select>
        <Button type="submit">Filtrele</Button>
      </form>
      {products.length === 0 ? <Empty title="Sonuç bulunamadı">Filtreleri değiştirip tekrar deneyin.</Empty> : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{products.map((p) => <ProductCard key={p.id} p={p} />)}</div>
      )}
    </>
  );
}
