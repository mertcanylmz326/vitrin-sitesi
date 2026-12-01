import { notFound } from 'next/navigation';
import { PageHeader } from '@/components/ui/misc';
import { prisma } from '@/lib/db';
import { requireSeller } from '@/lib/rbac';
import { ProductForm } from '../product-form';

export const metadata = { title: 'Ürünü düzenle' };

export default async function EditProduct({ params }: { params: { id: string } }) {
  const { seller } = await requireSeller();
  const p = await prisma.product.findFirst({ where: { id: params.id, sellerId: seller.id, deletedAt: null } });
  if (!p || p.status === 'SOLD') notFound();
  const cats = await prisma.category.findMany({ where: { isActive: true, children: { none: {} } }, include: { parent: { select: { name: true } } }, orderBy: { name: 'asc' } });
  return (
    <>
      <PageHeader title="Ürünü düzenle" description="Başlık, açıklama, kategori veya görsel değişirse ürün yeniden onaya gider." />
      <ProductForm categories={cats.map((c) => ({ id: c.id, label: c.parent ? `${c.parent.name} › ${c.name}` : c.name }))}
        defaults={{ id: p.id, title: p.title, categoryId: p.categoryId, description: p.description, condition: p.condition, listingType: p.listingType, price: p.price?.toString(), stock: p.stock, era: p.era ?? undefined, originCountry: p.originCountry ?? undefined, provenance: p.provenance ?? undefined, authenticityNote: p.authenticityNote ?? undefined, weightGrams: p.weightGrams ?? undefined, desi: p.desi?.toString() }} />
    </>
  );
}
