import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Badge, Card, PageHeader } from '@/components/ui/misc';
import { prisma } from '@/lib/db';
import { formatDate } from '@/lib/format';
import { requireUser } from '@/lib/rbac';
import { deleteAddressAction, markNotificationsReadAction } from './actions';
import { AddressForm } from './address-form';

export const metadata = { title: 'Hesabım' };
export const dynamic = 'force-dynamic';

export default async function AccountPage() {
  const user = await requireUser();
  const [addresses, notes] = await Promise.all([
    prisma.address.findMany({ where: { userId: user.id, deletedAt: null }, orderBy: { createdAt: 'desc' } }),
    prisma.notification.findMany({ where: { userId: user.id }, orderBy: { createdAt: 'desc' }, take: 20 }),
  ]);
  return (
    <div className="space-y-10">
      <PageHeader title="Hesabım" />
      <Card className="flex flex-wrap items-center gap-4 p-4 text-sm">
        <div><p className="font-medium">{user.name}</p><p className="text-muted">{user.email} · {user.phone}</p></div>
        <div className="flex gap-2">{user.emailVerified ? <Badge tone="ok">E-posta doğrulandı</Badge> : <Badge tone="warn">E-posta doğrulanmadı</Badge>}{user.phoneVerifiedAt ? <Badge tone="ok">Telefon doğrulandı</Badge> : <Badge tone="warn">Telefon doğrulanmadı</Badge>}</div>
        {(!user.emailVerified || !user.phoneVerifiedAt) && <Link href="/verify" className="text-primary underline">Şimdi doğrula</Link>}
      </Card>

      <section id="adresler" aria-labelledby="addr" className="space-y-4">
        <h2 id="addr" className="text-xl font-semibold">Adreslerim</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          {addresses.map((a) => (
            <Card key={a.id} className="p-4 text-sm">
              <div className="mb-1 flex items-center justify-between"><p className="font-medium">{a.title}</p><Badge tone={a.type === 'BILLING' ? 'primary' : 'neutral'}>{a.type === 'BILLING' ? (a.customerType === 'CORPORATE' ? 'Fatura · Kurumsal' : 'Fatura · Bireysel') : 'Teslimat'}</Badge></div>
              <p className="text-muted">{a.companyName ?? a.fullName}<br />{a.addressLine}<br />{a.district} / {a.city}</p>
              <form action={deleteAddressAction} className="mt-2"><input type="hidden" name="id" value={a.id} /><Button variant="ghost" size="sm">Sil</Button></form>
            </Card>
          ))}
        </div>
        <Card className="p-4"><h3 className="mb-3 font-medium">Yeni adres ekle</h3><AddressForm /></Card>
      </section>

      <section aria-labelledby="notes">
        <div className="mb-3 flex items-center justify-between"><h2 id="notes" className="text-xl font-semibold">Bildirimler</h2><form action={markNotificationsReadAction}><Button variant="ghost" size="sm">Tümünü okundu yap</Button></form></div>
        {notes.length === 0 ? <p className="text-sm text-muted">Bildirim yok.</p> : (
          <ul className="divide-y divide-line rounded-lg border border-line bg-surface text-sm">
            {notes.map((n) => <li key={n.id} className="flex items-start justify-between gap-4 p-3"><div><p className={n.readAt ? '' : 'font-medium'}>{n.title}</p><p className="text-muted">{n.body}</p></div><span className="shrink-0 text-xs text-muted">{formatDate(n.createdAt)}</span></li>)}
          </ul>
        )}
      </section>
    </div>
  );
}
