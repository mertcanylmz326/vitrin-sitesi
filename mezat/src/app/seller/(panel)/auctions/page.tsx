import Link from 'next/link';
import { LinkButton } from '@/components/ui/button';
import { Badge, Empty, PageHeader, TableWrap, Td, Th } from '@/components/ui/misc';
import { prisma } from '@/lib/db';
import { formatDate, formatTRY } from '@/lib/format';
import { requireSeller } from '@/lib/rbac';

export const metadata = { title: 'Mezatlar' };
export const dynamic = 'force-dynamic';

const LABEL: Record<string, string> = { DRAFT: 'Taslak', SCHEDULED: 'Planlandı', LIVE: 'Canlı', ENDED_PENDING_PAYMENT: 'Ödeme bekleniyor', COMPLETED: 'Tamamlandı', UNSOLD: 'Satılmadı', PAYMENT_DEFAULTED: 'Ödenmedi', CANCELLED: 'İptal' };

export default async function SellerAuctions() {
  const { seller } = await requireSeller();
  const list = await prisma.auction.findMany({ where: { sellerId: seller.id }, orderBy: { startsAt: 'desc' }, take: 100, include: { product: { select: { title: true } } } });
  return (
    <>
      <PageHeader title="Mezatlar" actions={<LinkButton href="/seller/auctions/new">Yeni mezat</LinkButton>} />
      {list.length === 0 ? <Empty title="Henüz mezat planlamadınız" /> : (
        <TableWrap><thead><tr><Th>Ürün</Th><Th>Başlangıç</Th><Th>Güncel fiyat</Th><Th>Teklif</Th><Th>Durum</Th></tr></thead><tbody>
          {list.map((a) => <tr key={a.id}><Td><Link href={`/seller/auctions/${a.id}`} className="font-medium text-primary underline">{a.product.title}</Link></Td><Td>{formatDate(a.startsAt)}</Td><Td className="tnum">{formatTRY(a.currentPrice)}</Td><Td>{a.bidCount}</Td><Td><Badge tone={a.status === 'LIVE' ? 'live' : a.status === 'COMPLETED' ? 'ok' : 'neutral'}>{LABEL[a.status]}</Badge></Td></tr>)}
        </tbody></TableWrap>
      )}
    </>
  );
}
