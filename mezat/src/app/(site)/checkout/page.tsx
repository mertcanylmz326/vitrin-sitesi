import Link from 'next/link';
import { redirect } from 'next/navigation';
import { Card, Empty, PageHeader } from '@/components/ui/misc';
import { prisma } from '@/lib/db';
import { formatDate, formatTRY } from '@/lib/format';
import { requireUser } from '@/lib/rbac';
import { getSettings } from '@/server/settings';
import { CheckoutForm } from './checkout-form';

export const metadata = { title: 'Ödeme' };
export const dynamic = 'force-dynamic';

export default async function CheckoutPage({ searchParams }: { searchParams: { auction?: string } }) {
  const user = await requireUser();
  const [addresses, s] = await Promise.all([prisma.address.findMany({ where: { userId: user.id, deletedAt: null }, orderBy: { createdAt: 'desc' } }), getSettings()]);
  const delivery = addresses.filter((a) => a.type === 'DELIVERY');
  const billing = addresses.filter((a) => a.type === 'BILLING');

  let summary: React.ReactNode;
  if (searchParams.auction) {
    const a = await prisma.auction.findUnique({ where: { id: searchParams.auction }, include: { product: { select: { title: true } } } });
    if (!a || a.winnerId !== user.id || a.status !== 'ENDED_PENDING_PAYMENT') redirect('/orders');
    const ship = Number(a.finalPrice) >= s.freeShippingThreshold ? 0 : s.shippingFlatFee;
    summary = (
      <Card className="p-4">
        <p className="font-medium">{a.product.title}</p>
        <p className="tnum text-2xl font-bold">{formatTRY(Number(a.finalPrice) + ship)}</p>
        <p className="text-xs text-muted">Mezat bedeli {formatTRY(a.finalPrice)} + kargo {ship === 0 ? 'ücretsiz' : formatTRY(ship)} · Son ödeme: {formatDate(a.paymentDueAt)}</p>
      </Card>
    );
  } else {
    const count = await prisma.cartItem.count({ where: { userId: user.id } });
    if (count === 0) redirect('/cart');
    summary = <Card className="p-4 text-sm">Sepetinizdeki {count} ürün için ödeme yapacaksınız. <Link href="/cart" className="text-primary underline">Sepeti düzenle</Link></Card>;
  }

  return (
    <>
      <PageHeader title="Ödeme" description="Kart bilgileriniz bu sitede girilmez; güvenli ödeme sayfasında alınır. Ödemeniz, ürünü onaylayana kadar güvenli havuzda bekler." />
      <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
        {delivery.length === 0 || billing.length === 0 ? (
          <Empty title="Önce adres ekleyin">Ödeme için en az bir teslimat ve bir fatura adresi gerekir. <Link href="/account#adresler" className="text-primary underline">Adres ekle</Link></Empty>
        ) : (
          <CheckoutForm auctionId={searchParams.auction} delivery={delivery.map((a) => ({ id: a.id, label: `${a.title} — ${a.fullName}, ${a.district}/${a.city}` }))} billing={billing.map((a) => ({ id: a.id, label: `${a.title} — ${a.companyName ?? a.fullName} (${a.customerType === 'CORPORATE' ? 'Kurumsal' : 'Bireysel'})` }))} />
        )}
        <div>{summary}</div>
      </div>
    </>
  );
}
