import Link from 'next/link';
import { Badge, Card } from '@/components/ui/misc';
import { LinkButton } from '@/components/ui/button';
import { prisma } from '@/lib/db';
import { formatTRY, ORDER_STATUS_LABEL } from '@/lib/format';
import { requireUser } from '@/lib/rbac';

export const metadata = { title: 'Ödeme sonucu' };
export const dynamic = 'force-dynamic';

export default async function ResultPage({ searchParams }: { searchParams: { g?: string; ok?: string; m?: string } }) {
  const user = await requireUser();
  // Durum URL'deki "ok" parametresine değil, veritabanındaki gerçek sipariş durumuna göre gösterilir.
  const orders = searchParams.g ? await prisma.order.findMany({ where: { checkoutGroupId: searchParams.g, buyerId: user.id } }) : [];
  const paid = orders.length > 0 && orders.every((o) => o.status !== 'AWAITING_PAYMENT' && o.status !== 'CANCELLED');
  return (
    <div className="mx-auto max-w-lg space-y-4">
      <h1 className="text-2xl font-semibold">{paid ? 'Ödemeniz alındı' : 'Ödeme tamamlanmadı'}</h1>
      {!paid && <p className="text-sm text-muted">{searchParams.m ?? 'Ödeme başarısız oldu veya doğrulanamadı. Kartınızdan çekim yapıldıysa otomatik olarak iade edilir ya da destek ekibimiz sizinle iletişime geçer.'}</p>}
      {orders.map((o) => (
        <Card key={o.id} className="flex items-center justify-between p-4">
          <div><p className="font-medium">{o.orderNumber}</p><p className="tnum text-sm text-muted">{formatTRY(o.buyerTotal)}</p></div>
          <Badge tone={o.status === 'AWAITING_PAYMENT' ? 'warn' : 'ok'}>{ORDER_STATUS_LABEL[o.status]}</Badge>
        </Card>
      ))}
      <div className="flex gap-2"><LinkButton href="/orders">Siparişlerim</LinkButton><Link href="/" className="inline-flex h-10 items-center px-4 text-sm underline">Alışverişe devam</Link></div>
    </div>
  );
}
