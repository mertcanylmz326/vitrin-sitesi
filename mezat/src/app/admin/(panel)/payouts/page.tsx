import { Badge, Empty, PageHeader, TableWrap, Td, Th } from '@/components/ui/misc';
import { prisma } from '@/lib/db';
import { formatDate, formatTRY } from '@/lib/format';
import { PayoutPaidForm, PayoutRejectForm } from '../forms';

export const metadata = { title: 'Hak ediş ödemeleri' };
export const dynamic = 'force-dynamic';

export default async function AdminPayouts() {
  const [pending, done] = await Promise.all([
    prisma.payout.findMany({ where: { status: 'REQUESTED' }, orderBy: { requestedAt: 'asc' }, include: { seller: { select: { storeName: true, legalName: true } } } }),
    prisma.payout.findMany({ where: { status: { not: 'REQUESTED' } }, orderBy: { requestedAt: 'desc' }, take: 30, include: { seller: { select: { storeName: true } } } }),
  ]);
  return (
    <>
      <PageHeader title="Hak ediş ödemeleri" description="Çekim talepleri satıcının kayıtlı IBAN'ına, hesap sahibi unvanla uyuşuyorsa gönderilir. Bankadan gönderdikten sonra referansı girin." />
      {pending.length === 0 ? <Empty title="Bekleyen talep yok" /> : (
        <TableWrap><thead><tr><Th>Tarih</Th><Th>Satıcı</Th><Th>IBAN / hesap sahibi</Th><Th>Tutar</Th><Th>Öde</Th><Th>Reddet</Th></tr></thead><tbody>
          {pending.map((p) => <tr key={p.id}><Td>{formatDate(p.requestedAt)}</Td><Td>{p.seller.storeName}</Td><Td><span className="font-mono text-xs">{p.ibanSnapshot}</span><p className="text-xs text-muted">{p.holderSnapshot}</p></Td><Td className="tnum font-medium">{formatTRY(p.amount)}</Td><Td><PayoutPaidForm id={p.id} /></Td><Td><PayoutRejectForm id={p.id} /></Td></tr>)}
        </tbody></TableWrap>
      )}
      <h2 className="mb-3 mt-10 text-lg font-semibold">Geçmiş</h2>
      <TableWrap><thead><tr><Th>Tarih</Th><Th>Satıcı</Th><Th>Tutar</Th><Th>Durum</Th><Th>Referans / neden</Th></tr></thead><tbody>
        {done.map((p) => <tr key={p.id}><Td>{formatDate(p.requestedAt)}</Td><Td>{p.seller.storeName}</Td><Td className="tnum">{formatTRY(p.amount)}</Td><Td><Badge tone={p.status === 'PAID' ? 'ok' : 'live'}>{p.status}</Badge></Td><Td className="text-xs">{p.providerRef ?? p.failureReason}</Td></tr>)}
      </tbody></TableWrap>
    </>
  );
}
