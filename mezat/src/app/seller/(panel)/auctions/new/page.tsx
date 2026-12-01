import { PageHeader, Empty } from '@/components/ui/misc';
import { prisma } from '@/lib/db';
import { requireSeller } from '@/lib/rbac';
import { AuctionForm } from './auction-form';

export const metadata = { title: 'Yeni mezat' };

export default async function NewAuction({ searchParams }: { searchParams: { product?: string } }) {
  const { seller } = await requireSeller();
  const products = await prisma.product.findMany({
    where: { sellerId: seller.id, listingType: 'AUCTION', deletedAt: null, status: { in: ['APPROVED', 'ACTIVE'] }, auctions: { none: { status: { in: ['SCHEDULED', 'LIVE', 'ENDED_PENDING_PAYMENT'] } } } },
    select: { id: true, title: true },
  });
  return (
    <>
      <PageHeader title="Yeni mezat" />
      {products.length === 0 ? <Empty title="Mezata uygun ürün yok">Önce "Canlı mezat" türünde bir ürün ekleyin ve yönetici onayını bekleyin.</Empty> : <AuctionForm products={products} preselect={searchParams.product} />}
    </>
  );
}
