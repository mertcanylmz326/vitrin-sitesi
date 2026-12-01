import Link from 'next/link';
import { Badge, Card, PageHeader, Stat, TableWrap, Td, Th } from '@/components/ui/misc';
import { prisma } from '@/lib/db';
import { formatDate, formatTRY } from '@/lib/format';
import { requireSeller } from '@/lib/rbac';
import { sellerBalance } from '@/server/ledger';
import { PayoutForm } from './payout-form';

export const metadata = { title: 'Finans' };
export const dynamic = 'force-dynamic';

const TYPE: Record<string, string> = { SALE_REVENUE: 'Satış bedeli', COMMISSION: 'Komisyon', SERVICE_FEE: 'Hizmet bedeli', SHIPPING_DEDUCTION: 'Kargo kesintisi', VAT_ON_FEES: 'Komisyon KDV', REFUND_REVERSAL: 'İade', PAYOUT: 'Ödeme/çekim', PENALTY: 'Ceza', ADJUSTMENT: 'Düzeltme' };

export default async function SellerFinance() {
  const { seller } = await requireSeller();
  const [balance, held, ledger, payouts, invoices, bank] = await Promise.all([
    sellerBalance(prisma, seller.id),
    prisma.escrowHold.aggregate({ where: { sellerId: seller.id, status: { in: ['HELD', 'RELEASE_PENDING', 'FROZEN'] } }, _sum: { sellerAmount: true } }),
    prisma.ledgerEntry.findMany({ where: { sellerId: seller.id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 100, include: { order: { select: { orderNumber: true } } } }),
    prisma.payout.findMany({ where: { sellerId: seller.id }, orderBy: { requestedAt: 'desc' }, take: 20 }),
    prisma.invoice.findMany({ where: { sellerId: seller.id, pdfKey: { not: null } }, orderBy: { createdAt: 'desc' }, take: 30, include: { order: { select: { orderNumber: true } } } }),
    prisma.sellerProfile.findUniqueOrThrow({ where: { id: seller.id }, select: { iban: true, ibanHolderName: true } }),
  ]);
  const maskedIban = `${bank.iban.slice(0, 4)} •••• •••• •••• ${bank.iban.slice(-4)}`;
  return (
    <>
      <PageHeader title="Finans" description="Cari hesap ekstreniz ve hak ediş durumunuz." />
      <div className="mb-8 grid gap-4 sm:grid-cols-3">
        <Stat label="Çekilebilir bakiye" value={formatTRY(balance.toFixed(2))} /><Stat label="Havuzda bekleyen" value={formatTRY(held._sum.sellerAmount ?? 0)} hint="Teslim onayı + iade süresi sonrası serbest kalır" /><Stat label="Ödeme IBAN'ı" value={<span className="text-base">{maskedIban}</span>} hint={bank.ibanHolderName} />
      </div>
      <Card className="mb-8 p-4"><h2 className="mb-3 font-medium">Hak ediş çekimi</h2><PayoutForm /></Card>

      <h2 className="mb-3 text-lg font-semibold">Cari hesap ekstresi</h2>
      <div className="mb-8"><TableWrap><thead><tr><Th>Tarih</Th><Th>Açıklama</Th><Th>Tür</Th><Th className="text-right">Tutar</Th><Th className="text-right">Bakiye</Th></tr></thead><tbody>
        {ledger.map((l) => <tr key={l.id}><Td>{formatDate(l.createdAt)}</Td><Td>{l.description}{l.order && <span className="text-muted"> · {l.order.orderNumber}</span>}</Td><Td>{TYPE[l.type]}</Td><Td className={`tnum text-right ${Number(l.amount) < 0 ? 'text-live' : 'text-ok'}`}>{formatTRY(l.amount)}</Td><Td className="tnum text-right">{formatTRY(l.balanceAfter)}</Td></tr>)}
        {ledger.length === 0 && <tr><Td colSpan={5} className="text-center text-muted">Henüz hareket yok.</Td></tr>}
      </tbody></TableWrap></div>

      <h2 className="mb-3 text-lg font-semibold">Çekim talepleri</h2>
      <div className="mb-8"><TableWrap><thead><tr><Th>Tarih</Th><Th>Tutar</Th><Th>Durum</Th><Th>Referans</Th></tr></thead><tbody>
        {payouts.map((p) => <tr key={p.id}><Td>{formatDate(p.requestedAt)}</Td><Td className="tnum">{formatTRY(p.amount)}</Td><Td><Badge tone={p.status === 'PAID' ? 'ok' : p.status === 'REJECTED' ? 'live' : 'warn'}>{{ REQUESTED: 'Bekliyor', APPROVED: 'Onaylandı', PROCESSING: 'İşleniyor', PAID: 'Ödendi', FAILED: 'Başarısız', REJECTED: 'Reddedildi' }[p.status]}</Badge></Td><Td className="text-xs">{p.providerRef ?? p.failureReason ?? '-'}</Td></tr>)}
        {payouts.length === 0 && <tr><Td colSpan={4} className="text-center text-muted">Talep yok.</Td></tr>}
      </tbody></TableWrap></div>

      <h2 className="mb-3 text-lg font-semibold">Faturalar</h2>
      <TableWrap><thead><tr><Th>Tarih</Th><Th>Sipariş</Th><Th>Tür</Th><Th>No</Th><Th className="text-right">Tutar</Th><Th></Th></tr></thead><tbody>
        {invoices.map((i) => <tr key={i.id}><Td>{formatDate(i.issueDate)}</Td><Td>{i.order.orderNumber}</Td><Td>{{ SALES_TO_BUYER: 'Satış faturası', COMMISSION_TO_SELLER: 'Komisyon faturası', CREDIT_NOTE: 'İade faturası' }[i.kind]}</Td><Td className="font-mono text-xs">{i.invoiceNumber}</Td><Td className="tnum text-right">{formatTRY(i.total)}</Td><Td><Link href={`/api/files/${i.pdfKey}`} target="_blank" className="text-primary underline">Görüntüle</Link></Td></tr>)}
        {invoices.length === 0 && <tr><Td colSpan={6} className="text-center text-muted">Fatura yok.</Td></tr>}
      </tbody></TableWrap>
    </>
  );
}
