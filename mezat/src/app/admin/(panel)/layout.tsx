import { PanelShell } from '@/components/layout/panel-shell';
import { requireAdmin } from '@/lib/rbac';

export const dynamic = 'force-dynamic';

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const admin = await requireAdmin();
  return (
    <PanelShell
      title="Yönetim" user={admin.email}
      nav={[
        { href: '/admin', label: 'Özet' }, { href: '/admin/sellers', label: 'Satıcı başvuruları' }, { href: '/admin/products', label: 'Ürün denetimi' },
        { href: '/admin/orders', label: 'Siparişler' }, { href: '/admin/escrow', label: 'Havuz (escrow)' }, { href: '/admin/disputes', label: 'İhtilaflar' },
        { href: '/admin/payouts', label: 'Hak ediş ödemeleri' }, { href: '/admin/catalog', label: 'Kategori, KDV, komisyon' }, { href: '/admin/settings', label: 'Ayarlar' },
        { href: '/admin/reports', label: 'Raporlar' }, { href: '/admin/audit', label: 'Denetim kaydı' },
      ]}
    >
      {children}
    </PanelShell>
  );
}
