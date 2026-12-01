import { PageHeader } from '@/components/ui/misc';
import { prisma } from '@/lib/db';
import { requireSeller } from '@/lib/rbac';
import { ProductForm } from '../product-form';

export const metadata = { title: 'Yeni ürün' };

export default async function NewProduct() {
  await requireSeller();
  const cats = await prisma.category.findMany({ where: { isActive: true, children: { none: {} } }, include: { parent: { select: { name: true } } }, orderBy: { name: 'asc' } });
  return (
    <>
      <PageHeader title="Yeni ürün" />
      <ProductForm categories={cats.map((c) => ({ id: c.id, label: c.parent ? `${c.parent.name} › ${c.name}` : c.name }))} />
    </>
  );
}
