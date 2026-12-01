'use client';

import { ActionForm, SubmitButton } from '@/components/ui/action-form';
import { Field, Input, Select } from '@/components/ui/inputs';
import { createAuctionAction } from '../actions';

export function AuctionForm({ products, preselect }: { products: { id: string; title: string }[]; preselect?: string }) {
  return (
    <ActionForm action={createAuctionAction} className="max-w-2xl gap-4 sm:grid-cols-2">
      {(s) => (
        <>
          <Field label="Ürün" className="sm:col-span-2" error={s?.errors?.productId}><Select name="productId" defaultValue={preselect ?? ''} required><option value="" disabled>Seçin</option>{products.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}</Select></Field>
          <Field label="Başlangıç fiyatı (TL)" hint="KDV dahil" error={s?.errors?.startingPrice}><Input name="startingPrice" inputMode="decimal" required /></Field>
          <Field label="Minimum artış / pey (TL)" error={s?.errors?.minIncrement}><Input name="minIncrement" inputMode="decimal" required /></Field>
          <Field label="Rezerv fiyat (TL, isteğe bağlı)" hint="Gizli kalır. Ulaşılmazsa satış olmaz." error={s?.errors?.reservePrice}><Input name="reservePrice" inputMode="decimal" /></Field>
          <Field label="Yayın bağlantısı (isteğe bağlı)" hint="Canlı yayın sayfanızın bağlantısı" error={s?.errors?.streamUrl}><Input name="streamUrl" type="url" /></Field>
          <Field label="Başlangıç (İstanbul saati)" error={s?.errors?.startsAt}><Input name="startsAt" type="datetime-local" required /></Field>
          <Field label="Bitiş (İstanbul saati)" error={s?.errors?.endsAt}><Input name="endsAt" type="datetime-local" required /></Field>
          <p className="text-xs text-muted sm:col-span-2">Son 10 saniyede gelen teklif süreyi 15 saniye uzatır; bitiş bu yüzden planlanandan sonra olabilir. Kazanan 24 saat içinde ödeme yapmak zorundadır.</p>
          <div className="sm:col-span-2"><SubmitButton size="lg">Mezatı planla</SubmitButton></div>
        </>
      )}
    </ActionForm>
  );
}
