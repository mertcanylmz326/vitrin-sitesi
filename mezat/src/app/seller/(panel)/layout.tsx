import { PanelShell } from '@/components/layout/panel-shell';
import { requireSeller } from '@/lib/rbac';

export default async function SellerLayout({ children }: { children: React.ReactNode }) {
  const { user, seller } = await requireSeller();
  return (
    <PanelShell
      title={seller.storeName} user={user.email}
      nav={[{ href: '/seller', label: 'Özet' }, { href: '/seller/products', label: 'Ürünler' }, { href: '/seller/auctions', label: 'Mezatlar' }, { href: '/seller/orders', label: 'Siparişler' }, { href: '/seller/disputes', label: 'İtirazlar' }, { href: '/seller/finance', label: 'Finans' }]}
    >
      {children}
    </PanelShell>
  );
}
