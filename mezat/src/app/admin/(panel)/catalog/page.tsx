import { Button } from '@/components/ui/button';
import { ConfirmForm } from '@/components/ui/action-form';
import { Select } from '@/components/ui/inputs';
import { Badge, Card, PageHeader, TableWrap, Td, Th } from '@/components/ui/misc';
import { prisma } from '@/lib/db';
import { formatTRY } from '@/lib/format';
import { toggleCategoryAction, toggleRuleAction, updateCategoryVatAction } from '../actions';
import { CategoryForm, RuleForm, VatForm } from '../forms';

export const metadata = { title: 'Kategori, KDV ve komisyon' };
export const dynamic = 'force-dynamic';

export default async function CatalogAdmin() {
  const [cats, vats, rules, sellers] = await Promise.all([
    prisma.category.findMany({ orderBy: [{ parentId: 'asc' }, { name: 'asc' }], include: { parent: { select: { name: true } }, vatRate: true } }),
    prisma.vatRate.findMany({ where: { isActive: true }, orderBy: { ratePct: 'asc' } }),
    prisma.commissionRule.findMany({ orderBy: { createdAt: 'desc' }, include: { category: { select: { name: true } }, seller: { select: { storeName: true } } } }),
    prisma.sellerProfile.findMany({ where: { status: 'APPROVED' }, select: { id: true, storeName: true }, orderBy: { storeName: 'asc' } }),
  ]);
  const vatOpts = vats.map((v) => ({ id: v.id, name: v.name }));
  return (
    <div className="space-y-10">
      <PageHeader title="Kategori, KDV ve komisyon" description="Komisyon seçimi: satıcı + kategori + satış türü eşleşmesi en özel olan kazanır; eşitlikte öncelik. Değişiklikler yalnızca yeni siparişleri etkiler." />

      <section className="space-y-3"><h2 className="text-lg font-semibold">Komisyon kuralları</h2>
        <Card className="p-4"><RuleForm categories={cats.map((c) => ({ id: c.id, name: c.parent ? `${c.parent.name} › ${c.name}` : c.name }))} sellers={sellers.map((s) => ({ id: s.id, name: s.storeName }))} /></Card>
        <TableWrap><thead><tr><Th>Kapsam</Th><Th>Komisyon</Th><Th>Hizmet bedeli</Th><Th>Kargo kesintisi</Th><Th>Öncelik</Th><Th>Durum</Th><Th></Th></tr></thead><tbody>
          {rules.map((r) => <tr key={r.id}><Td>{[r.seller?.storeName, r.category?.name, r.listingType === 'AUCTION' ? 'Mezat' : r.listingType === 'FIXED_PRICE' ? 'Sabit fiyat' : null].filter(Boolean).join(' · ') || 'Genel (tümü)'}</Td><Td>%{r.commissionPct.toString()}</Td><Td>{formatTRY(r.serviceFee)}</Td><Td>%{r.shippingDeductionPct.toString()}</Td><Td>{r.priority}</Td><Td><Badge tone={r.isActive ? 'ok' : 'neutral'}>{r.isActive ? 'Aktif' : 'Pasif'}</Badge></Td>
            <Td><ConfirmForm action={toggleRuleAction} confirm="Kuralın durumu değiştirilsin mi?"><input type="hidden" name="id" value={r.id} /><Button variant="ghost" size="sm">{r.isActive ? 'Pasifleştir' : 'Aktifleştir'}</Button></ConfirmForm></Td></tr>)}
          {rules.length === 0 && <tr><Td colSpan={7} className="text-center text-muted">Kural yok; ayarlardaki varsayılan komisyon uygulanır.</Td></tr>}
        </tbody></TableWrap>
      </section>

      <section className="space-y-3"><h2 className="text-lg font-semibold">KDV oranları</h2>
        <Card className="p-4"><VatForm /></Card>
        <div className="flex flex-wrap gap-2">{vats.map((v) => <Badge key={v.id} tone="primary">{v.name}</Badge>)}</div>
      </section>

      <section className="space-y-3"><h2 className="text-lg font-semibold">Kategoriler</h2>
        <Card className="p-4"><CategoryForm parents={cats.filter((c) => !c.parentId).map((c) => ({ id: c.id, name: c.name }))} vats={vatOpts} /></Card>
        <TableWrap><thead><tr><Th>Kategori</Th><Th>KDV</Th><Th>Durum</Th><Th></Th></tr></thead><tbody>
          {cats.map((c) => <tr key={c.id}><Td>{c.parent ? `${c.parent.name} › ` : ''}{c.name}</Td>
            <Td><form action={updateCategoryVatAction} className="flex items-center gap-2"><input type="hidden" name="id" value={c.id} /><Select name="vatRateId" defaultValue={c.vatRateId} className="h-8 w-32" aria-label="KDV">{vatOpts.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</Select><Button variant="outline" size="sm">Kaydet</Button></form></Td>
            <Td><Badge tone={c.isActive ? 'ok' : 'neutral'}>{c.isActive ? 'Aktif' : 'Pasif'}</Badge></Td>
            <Td><form action={toggleCategoryAction}><input type="hidden" name="id" value={c.id} /><Button variant="ghost" size="sm">{c.isActive ? 'Pasifleştir' : 'Aktifleştir'}</Button></form></Td></tr>)}
        </tbody></TableWrap>
      </section>
    </div>
  );
}
