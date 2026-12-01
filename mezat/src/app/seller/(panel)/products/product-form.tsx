'use client';

import { useState } from 'react';
import { ActionForm, SubmitButton } from '@/components/ui/action-form';
import { Field, Input, Select, Textarea } from '@/components/ui/inputs';
import { CONDITION_LABEL } from '@/lib/format';
import { createProductAction, updateProductAction } from './actions';

export interface ProductDefaults {
  id?: string; title?: string; categoryId?: string; description?: string; condition?: string; listingType?: string; price?: string; stock?: number;
  era?: string; originCountry?: string; provenance?: string; authenticityNote?: string; weightGrams?: number; desi?: string;
}

export function ProductForm({ categories, defaults }: { categories: { id: string; label: string }[]; defaults?: ProductDefaults }) {
  const editing = !!defaults?.id;
  const [type, setType] = useState(defaults?.listingType ?? 'FIXED_PRICE');
  const [cond, setCond] = useState(defaults?.condition ?? 'GOOD');
  const d = defaults ?? {};
  return (
    <ActionForm action={editing ? updateProductAction : createProductAction} className="max-w-3xl gap-4 sm:grid-cols-2">
      {(s) => (
        <>
          {editing && <input type="hidden" name="id" value={d.id} />}
          <Field label="Başlık" className="sm:col-span-2" error={s?.errors?.title}><Input name="title" defaultValue={d.title} required maxLength={120} /></Field>
          <Field label="Kategori" error={s?.errors?.categoryId}><Select name="categoryId" defaultValue={d.categoryId ?? ''} required><option value="" disabled>Seçin</option>{categories.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</Select></Field>
          <Field label="Durum"><Select name="condition" value={cond} onChange={(e) => setCond(e.target.value)}>{Object.entries(CONDITION_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
          <Field label="Satış şekli">
            {editing ? <Input value={type === 'AUCTION' ? 'Canlı mezat' : 'Sabit fiyat'} disabled /> : <Select name="listingType" value={type} onChange={(e) => setType(e.target.value)}><option value="FIXED_PRICE">Sabit fiyat (Hemen al)</option><option value="AUCTION">Canlı mezat</option></Select>}
          </Field>
          {type === 'FIXED_PRICE' ? (
            <>
              <Field label="Fiyat (KDV dahil, TL)" error={s?.errors?.price}><Input name="price" inputMode="decimal" defaultValue={d.price} /></Field>
              <Field label="Stok adedi" error={s?.errors?.stock}><Input name="stock" type="number" min={1} defaultValue={d.stock ?? 1} /></Field>
            </>
          ) : <p className="self-end text-sm text-muted">Mezat fiyatını mezatı planlarken belirlersiniz.</p>}
          <Field label="Açıklama" className="sm:col-span-2" hint="Durumu, ölçüleri, kusurları açıkça yazın." error={s?.errors?.description}><Textarea name="description" defaultValue={d.description} required className="min-h-32" /></Field>
          {cond === 'ANTIQUE' && (
            <>
              <Field label="Dönem"><Input name="era" defaultValue={d.era} placeholder="Örn. 1920'ler, Osmanlı" /></Field>
              <Field label="Menşe ülke"><Input name="originCountry" defaultValue={d.originCountry} /></Field>
              <Field label="Geçmiş / provenans" className="sm:col-span-2"><Textarea name="provenance" defaultValue={d.provenance} className="min-h-16" /></Field>
              <Field label="Orijinallik notu" className="sm:col-span-2"><Textarea name="authenticityNote" defaultValue={d.authenticityNote} className="min-h-16" /></Field>
            </>
          )}
          <Field label="Ağırlık (gram)"><Input name="weightGrams" type="number" min={1} defaultValue={d.weightGrams} /></Field>
          <Field label="Desi"><Input name="desi" inputMode="decimal" defaultValue={d.desi} /></Field>
          <Field label={editing ? 'Yeni görsel ekle' : 'Görseller (en fazla 8)'} className="sm:col-span-2" hint="JPG, PNG veya WebP, her biri en fazla 6 MB. İlk görsel kapak olur." error={s?.errors?.images}><Input name="images" type="file" multiple accept="image/jpeg,image/png,image/webp" /></Field>
          <div className="sm:col-span-2"><SubmitButton size="lg">{editing ? 'Değişiklikleri kaydet' : 'Onaya gönder'}</SubmitButton></div>
        </>
      )}
    </ActionForm>
  );
}
