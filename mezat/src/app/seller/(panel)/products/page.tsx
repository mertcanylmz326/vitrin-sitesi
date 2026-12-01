import Link from 'next/link';
import { Button, LinkButton } from '@/components/ui/button';
import { ConfirmForm } from '@/components/ui/action-form';
import { Badge, Empty, PageHeader, TableWrap, Td, Th } from '@/components/ui/misc';
import { prisma } from '@/lib/db';
import { formatTRY } from '@/lib/format';
import { requireSeller } from '@/lib/rbac';
import { archiveProductAction } from './actions';

export const metadata = { title: 'Ürünler' };
export const dynamic = 'force-dynamic';

const STATUS: Record<string, { label: string; tone: 'ok' | 'warn' | 'live' | 'neutral' | 'primary' }> = {
  DRAFT: { label: 'Taslak', tone: 'neutral' }, PENDING_REVIEW: { label: 'Onay bekliyor', tone: 'warn' }, APPROVED: { label: 'Onaylı', tone: 'primary' },
  REJECTED: { label: 'Reddedildi', tone: 'live' }, ACTIVE: { label: 'Yayında', tone: 'ok' }, SOLD: { label: 'Satıldı', tone: 'neutral' }, ARCHIVED: { label: 'Arşiv', tone: 'neutral' },
};

export default async function SellerProducts() {
  const { seller } = await requireSeller();
  const products = await prisma.product.findMany({ where: { sellerId: seller.id, deletedAt: null }, orderBy: { createdAt: 'desc' }, include: { images: { take: 1, orderBy: { sortOrder: 'asc' } } } });
  return (
    <>
      <PageHeader title="Ürünler" description="Her ürün yayına girmeden önce yönetici tarafından denetlenir." actions={<LinkButton href="/seller/products/new">Yeni ürün</LinkButton>} />
      {products.length === 0 ? <Empty title="Henüz ürün eklemediniz" /> : (
        <TableWrap><thead><tr><Th>Ürün</Th><Th>Tür</Th><Th>Fiyat</Th><Th>Stok</Th><Th>Durum</Th><Th></Th></tr></thead><tbody>
          {products.map((p) => (
            <tr key={p.id}>
              <Td><div className="flex items-center gap-3">{p.images[0] ? <img src={p.images[0].url} alt="" className="h-10 w-10 rounded object-cover" /> : <div className="h-10 w-10 rounded bg-ink/5" />}<div><p className="font-medium">{p.title}</p>{p.rejectionReason && <p className="text-xs text-live">Ret nedeni: {p.rejectionReason}</p>}</div></div></Td>
              <Td>{p.listingType === 'AUCTION' ? 'Mezat' : 'Sabit fiyat'}</Td><Td className="tnum">{p.price ? formatTRY(p.price) : '-'}</Td><Td>{p.stock}</Td>
              <Td><Badge tone={STATUS[p.status]!.tone}>{STATUS[p.status]!.label}</Badge></Td>
              <Td><div className="flex gap-1">{p.status !== 'SOLD' && <Link href={`/seller/products/${p.id}`} className="rounded px-2 py-1 text-sm text-primary hover:bg-ink/5">Düzenle</Link>}
                {p.listingType === 'AUCTION' && ['APPROVED', 'ACTIVE'].includes(p.status) && <Link href={`/seller/auctions/new?product=${p.id}`} className="rounded px-2 py-1 text-sm text-primary hover:bg-ink/5">Mezat planla</Link>}
                {p.status !== 'SOLD' && <ConfirmForm action={archiveProductAction} confirm="Ürün arşive alınsın mı?"><input type="hidden" name="id" value={p.id} /><Button variant="ghost" size="sm">Arşivle</Button></ConfirmForm>}</div></Td>
            </tr>
          ))}
        </tbody></TableWrap>
      )}
    </>
  );
}
