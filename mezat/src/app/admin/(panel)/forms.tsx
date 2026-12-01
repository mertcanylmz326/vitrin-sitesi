'use client';

import { ActionForm, SubmitButton } from '@/components/ui/action-form';
import { Field, Input, Select, Textarea } from '@/components/ui/inputs';
import { SETTING_LABELS } from '@/server/settings-labels';
import {
  approveSellerAction, createCategoryAction, createRuleAction, createVatAction, decideSellerAction, disputeNoteAction, payoutPaidAction, payoutRejectAction,
  refundOrderAction, resolveDisputeAction, saveSettingsAction, setSellerCommissionAction, shipmentEventAction,
} from './actions';

const hid = (id: string) => <input type="hidden" name="id" value={id} />;

export const ApproveSellerForm = ({ id }: { id: string }) => (
  <ActionForm action={approveSellerAction}>{() => (<>{hid(id)}<SubmitButton pending="Onaylanıyor…">Satıcıyı onayla ve mağazayı aç</SubmitButton></>)}</ActionForm>
);

export const DecisionForm = ({ id }: { id: string }) => (
  <ActionForm action={decideSellerAction}>{() => (<>{hid(id)}
    <Field label="Karar"><Select name="decision"><option value="NEEDS_REVISION">Düzeltme iste</option><option value="REJECTED">Reddet</option><option value="SUSPENDED">Askıya al</option></Select></Field>
    <Field label="Satıcıya iletilecek açıklama"><Textarea name="note" required className="min-h-20" /></Field>
    <SubmitButton variant="outline">Kararı kaydet</SubmitButton></>)}</ActionForm>
);

export const SellerCommissionForm = ({ id, pct }: { id: string; pct: string }) => (
  <ActionForm action={setSellerCommissionAction}>{() => (<>{hid(id)}<Field label="Satıcıya özel komisyon (%)" hint="Boş bırakırsanız genel kurallar geçerli olur."><Input name="pct" defaultValue={pct} inputMode="decimal" /></Field><SubmitButton size="sm">Kaydet</SubmitButton></>)}</ActionForm>
);

export function CategoryForm({ parents, vats }: { parents: { id: string; name: string }[]; vats: { id: string; name: string }[] }) {
  return (
    <ActionForm action={createCategoryAction} resetOnSuccess className="sm:grid-cols-4 sm:items-end">
      {(s) => (<>
        <Field label="Kategori adı" error={s?.errors?.name}><Input name="name" required /></Field>
        <Field label="Üst kategori"><Select name="parentId" defaultValue=""><option value="">(Ana kategori)</option>{parents.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
        <Field label="KDV oranı" error={s?.errors?.vatRateId}><Select name="vatRateId" required defaultValue="">{<option value="" disabled>Seçin</option>}{vats.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</Select></Field>
        <SubmitButton>Ekle</SubmitButton>
      </>)}
    </ActionForm>
  );
}

export const VatForm = () => (
  <ActionForm action={createVatAction} resetOnSuccess className="sm:grid-cols-[10rem_auto] sm:items-end">{() => (<><Field label="KDV oranı (%)"><Input name="ratePct" inputMode="decimal" required /></Field><SubmitButton>Ekle</SubmitButton></>)}</ActionForm>
);

export function RuleForm({ categories, sellers }: { categories: { id: string; name: string }[]; sellers: { id: string; name: string }[] }) {
  return (
    <ActionForm action={createRuleAction} resetOnSuccess className="sm:grid-cols-4">
      {(s) => (<>
        <Field label="Kategori"><Select name="categoryId" defaultValue=""><option value="">Tümü</option>{categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        <Field label="Satıcı"><Select name="sellerId" defaultValue=""><option value="">Tümü</option>{sellers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        <Field label="Satış türü"><Select name="listingType" defaultValue=""><option value="">Tümü</option><option value="FIXED_PRICE">Sabit fiyat</option><option value="AUCTION">Mezat</option></Select></Field>
        <Field label="Öncelik" hint="Eşitlikte yüksek olan"><Input name="priority" type="number" defaultValue={0} /></Field>
        <Field label="Komisyon (%)" error={s?.errors?.commissionPct}><Input name="commissionPct" inputMode="decimal" required /></Field>
        <Field label="Sipariş başı hizmet bedeli (TL, KDV hariç)"><Input name="serviceFee" inputMode="decimal" defaultValue="0" /></Field>
        <Field label="Kargo anlaşma kesintisi (%)"><Input name="shippingDeductionPct" inputMode="decimal" defaultValue="0" /></Field>
        <div className="self-end"><SubmitButton>Kural ekle</SubmitButton></div>
      </>)}
    </ActionForm>
  );
}

export function SettingsForm({ values, defaults }: { values: Record<string, number | boolean>; defaults: Record<string, number | boolean> }) {
  return (
    <ActionForm action={saveSettingsAction} className="max-w-2xl sm:grid-cols-2">
      {() => (<>
        {Object.keys(defaults).map((k) => typeof defaults[k] === 'boolean'
          ? <label key={k} className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" name={k} defaultChecked={values[k] as boolean} /> {SETTING_LABELS[k]}</label>
          : <Field key={k} label={SETTING_LABELS[k] ?? k}><Input name={k} inputMode="decimal" defaultValue={String(values[k])} required /></Field>)}
        <div className="sm:col-span-2"><SubmitButton size="lg">Ayarları kaydet</SubmitButton></div>
      </>)}
    </ActionForm>
  );
}

export const RefundForm = ({ id }: { id: string }) => (
  <ActionForm action={refundOrderAction}>{() => (<>{hid(id)}
    <Field label="İade tutarı (TL)" hint="Boş bırakırsanız kalan tutarın tamamı iade edilir."><Input name="amount" inputMode="decimal" /></Field>
    <Field label="Neden"><Input name="reason" required /></Field>
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="cancel" /> Siparişi iptal olarak işaretle</label>
    <SubmitButton variant="danger" pending="İade yapılıyor…">Alıcıya iade et</SubmitButton></>)}</ActionForm>
);

export const ShipmentEventForm = ({ id, tracking }: { id: string; tracking: string }) => (
  <ActionForm action={shipmentEventAction}>{() => (<>{hid(id)}<input type="hidden" name="tracking" value={tracking} />
    <Field label="Kargo durumunu elle güncelle"><Select name="status" defaultValue="DELIVERED"><option value="IN_TRANSIT">Yolda</option><option value="OUT_FOR_DELIVERY">Dağıtımda</option><option value="DELIVERED">Teslim edildi</option><option value="RETURNING">İade yolunda</option><option value="RETURNED">İade edildi</option><option value="LOST">Kayıp</option></Select></Field>
    <SubmitButton size="sm" variant="outline">Güncelle</SubmitButton></>)}</ActionForm>
);

export const DisputeNoteForm = ({ id }: { id: string }) => (
  <ActionForm action={disputeNoteAction} resetOnSuccess>{() => (<>{hid(id)}
    <Field label="Mesaj / not"><Textarea name="body" required className="min-h-20" /></Field>
    <Field label="Talep durumu"><Select name="setStatus" defaultValue=""><option value="">Değiştirme</option><option value="AWAITING_SELLER">Satıcıdan bekleniyor</option><option value="AWAITING_BUYER">Alıcıdan bekleniyor</option><option value="UNDER_REVIEW">İnceleniyor</option></Select></Field>
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="internal" /> Yalnızca yöneticiler görsün (iç not)</label>
    <SubmitButton size="sm" variant="outline">Gönder</SubmitButton></>)}</ActionForm>
);

export const ResolveForm = ({ id, total }: { id: string; total: string }) => (
  <ActionForm action={resolveDisputeAction}>{() => (<>{hid(id)}
    <Field label="Karar"><Select name="outcome" defaultValue="REJECT"><option value="REFUND_FULL">Tam iade ({total} TL)</option><option value="REFUND_PARTIAL">Kısmi iade</option><option value="REJECT">Talebi reddet, ödeme satıcıya</option></Select></Field>
    <Field label="Kısmi iade tutarı (TL)"><Input name="amount" inputMode="decimal" /></Field>
    <Field label="Gerekçe (iki tarafa da gösterilir)"><Textarea name="resolution" required className="min-h-24" /></Field>
    <SubmitButton pending="Sonuçlandırılıyor…">Sonuçlandır</SubmitButton></>)}</ActionForm>
);

export const PayoutPaidForm = ({ id }: { id: string }) => (
  <ActionForm action={payoutPaidAction} className="min-w-52 gap-2">{() => (<>{hid(id)}<Input name="reference" placeholder="Banka referansı" required aria-label="Banka referansı" /><SubmitButton size="sm">Ödendi</SubmitButton></>)}</ActionForm>
);
export const PayoutRejectForm = ({ id }: { id: string }) => (
  <ActionForm action={payoutRejectAction} className="min-w-52 gap-2">{() => (<>{hid(id)}<Input name="reason" placeholder="Ret nedeni" required aria-label="Ret nedeni" /><SubmitButton size="sm" variant="outline">Reddet</SubmitButton></>)}</ActionForm>
);
