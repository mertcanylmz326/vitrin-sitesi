import Link from 'next/link';
import { Card, PageHeader, Stat } from '@/components/ui/misc';
import { prisma } from '@/lib/db';
import { formatTRY } from '@/lib/format';

export const metadata = { title: 'Yönetim özeti' };

export default async function AdminHome() {
  const since = new Date(Date.now() - 30 * 86_400_000);
  const paidWhere = { paidAt: { gte: since }, status: { notIn: ['AWAITING_PAYMENT', 'CANCELLED'] as never[] } };
  const [sellers, products, disputes, releasePending, payouts, live, gmv, invErr, mismatches, escrowSum] = await Promise.all([
    prisma.sellerProfile.count({ where: { status: 'PENDING_REVIEW' } }),
    prisma.product.count({ where: { status: 'PENDING_REVIEW', deletedAt: null } }),
    prisma.dispute.count({ where: { status: { in: ['OPEN', 'AWAITING_SELLER', 'AWAITING_BUYER', 'UNDER_REVIEW'] } } }),
    prisma.escrowHold.count({ where: { status: 'RELEASE_PENDING' } }),
    prisma.payout.count({ where: { status: 'REQUESTED' } }),
    prisma.auction.count({ where: { status: 'LIVE' } }),
    prisma.order.aggregate({ where: paidWhere, _sum: { buyerTotal: true, commissionAmount: true, serviceFeeAmount: true }, _count: true }),
    prisma.invoice.count({ where: { status: 'ERROR' } }),
    prisma.auditLog.count({ where: { action: 'PAYMENT_AMOUNT_MISMATCH', createdAt: { gte: since } } }),
    prisma.escrowHold.aggregate({ where: { status: { in: ['HELD', 'RELEASE_PENDING', 'FROZEN'] } }, _sum: { heldAmount: true } }),
  ]);
  const todo = (n: number, label: string, href: string) => <Link href={href} className={`flex items-center justify-between rounded-lg border p-4 ${n > 0 ? 'border-warn bg-warn/5' : 'border-line bg-surface'}`}><span className="text-sm">{label}</span><span className="tnum text-2xl font-semibold">{n}</span></Link>;
  return (
    <>
      <PageHeader title="Yönetim özeti" description="Son 30 gün" />
      <div className="mb-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Ciro (ödenmiş siparişler)" value={formatTRY(gmv._sum.buyerTotal ?? 0)} hint={`${gmv._count} sipariş`} />
        <Stat label="Komisyon + hizmet geliri" value={formatTRY(Number(gmv._sum.commissionAmount ?? 0) + Number(gmv._sum.serviceFeeAmount ?? 0))} hint="KDV hariç" />
        <Stat label="Havuzdaki toplam" value={formatTRY(escrowSum._sum.heldAmount ?? 0)} />
        <Stat label="Canlı mezat" value={live} />
      </div>
      <h2 className="mb-3 font-medium">Bekleyen işler</h2>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {todo(sellers, 'Onay bekleyen satıcı', '/admin/sellers')}{todo(products, 'Denetim bekleyen ürün', '/admin/products')}{todo(disputes, 'Açık ihtilaf', '/admin/disputes')}
        {todo(releasePending, 'Serbest bırakılacak hak ediş', '/admin/escrow')}{todo(payouts, 'Ödenecek çekim talebi', '/admin/payouts')}{todo(invErr, 'Hatalı fatura', '/admin/orders')}
      </div>
      {mismatches > 0 && <Card className="mt-6 border-live p-4 text-sm"><b>{mismatches} ödeme tutar uyuşmazlığı</b> kaydedildi. <Link href="/admin/audit?action=PAYMENT_AMOUNT_MISMATCH" className="text-primary underline">Denetim kaydında inceleyin</Link>; sağlayıcı panelinden ilgili ödemeyi kontrol edin.</Card>}
    </>
  );
}
