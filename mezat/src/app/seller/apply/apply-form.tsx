'use client';

import { useState } from 'react';
import { ActionForm, SubmitButton } from '@/components/ui/action-form';
import { Field, Input, Select, Textarea } from '@/components/ui/inputs';
import { submitApplicationAction } from './actions';

export interface DocSpec { type: string; label: string }

export function ApplyForm({ docsIndividual, docsCorporate, defaults }: { docsIndividual: DocSpec[]; docsCorporate: DocSpec[]; defaults?: Record<string, string> }) {
  const [ct, setCt] = useState<'INDIVIDUAL' | 'CORPORATE'>((defaults?.customerType as 'INDIVIDUAL' | 'CORPORATE') ?? 'CORPORATE');
  const dv = (k: string) => defaults?.[k] ?? '';
  const docs = ct === 'CORPORATE' ? docsCorporate : docsIndividual;
  return (
    <ActionForm action={submitApplicationAction} className="gap-8">
      {(s) => (
        <>
          <fieldset className="grid gap-4 sm:grid-cols-2">
            <legend className="mb-2 text-lg font-semibold">Mağaza ve firma bilgileri</legend>
            <Field label="Mağaza adı" error={s?.errors?.storeName}><Input name="storeName" defaultValue={dv('storeName')} required /></Field>
            <Field label="Satıcı türü"><Select name="customerType" value={ct} onChange={(e) => setCt(e.target.value as 'INDIVIDUAL' | 'CORPORATE')}><option value="CORPORATE">Şirket (Ltd./A.Ş./Kolektif)</option><option value="INDIVIDUAL">Şahıs işletmesi</option></Select></Field>
            <Field label={ct === 'CORPORATE' ? 'Ticari unvan' : 'Ad soyad / işletme adı'} error={s?.errors?.legalName}><Input name="legalName" defaultValue={dv('legalName')} required /></Field>
            <Field label={ct === 'CORPORATE' ? 'Vergi numarası (10 hane)' : 'T.C. Kimlik No (11 hane)'} error={s?.errors?.taxNumber}><Input name="taxNumber" inputMode="numeric" defaultValue={dv('taxNumber')} required /></Field>
            <Field label="Vergi dairesi" error={s?.errors?.taxOffice}><Input name="taxOffice" defaultValue={dv('taxOffice')} required /></Field>
            {ct === 'CORPORATE' && <Field label="Mersis numarası (16 hane)" error={s?.errors?.mersisNo}><Input name="mersisNo" inputMode="numeric" defaultValue={dv('mersisNo')} /></Field>}
            <Field label="Ticaret sicil numarası"><Input name="tradeRegistryNo" defaultValue={dv('tradeRegistryNo')} /></Field>
            <Field label="KEP adresi (varsa)"><Input name="kepAddress" type="email" defaultValue={dv('kepAddress')} /></Field>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="isEInvoiceTaxpayer" defaultChecked={defaults?.isEInvoiceTaxpayer === 'true'} /> e-Fatura mükellefiyim</label>
            <Field label="e-Fatura posta kutusu etiketi (varsa)"><Input name="eInvoiceAlias" defaultValue={dv('eInvoiceAlias')} /></Field>
          </fieldset>

          <fieldset className="grid gap-4 sm:grid-cols-2">
            <legend className="mb-2 text-lg font-semibold">Banka ve iletişim</legend>
            <Field label="IBAN" hint="TR ile başlayan 26 karakter" error={s?.errors?.iban}><Input name="iban" defaultValue={dv('iban')} required /></Field>
            <Field label="IBAN hesap sahibi" hint="Ticari unvan/ad ile aynı olmalı" error={s?.errors?.ibanHolderName}><Input name="ibanHolderName" defaultValue={dv('ibanHolderName')} required /></Field>
            <Field label="İletişim e-postası" error={s?.errors?.contactEmail}><Input name="contactEmail" type="email" defaultValue={dv('contactEmail')} required /></Field>
            <Field label="İletişim telefonu" error={s?.errors?.contactPhone}><Input name="contactPhone" type="tel" defaultValue={dv('contactPhone')} required /></Field>
            <Field label="İl" error={s?.errors?.city}><Input name="city" defaultValue={dv('city')} required /></Field>
            <Field label="İlçe" error={s?.errors?.district}><Input name="district" defaultValue={dv('district')} required /></Field>
            <Field label="İş yeri adresi" className="sm:col-span-2" error={s?.errors?.businessAddress}><Textarea name="businessAddress" defaultValue={dv('businessAddress')} required className="min-h-16" /></Field>
            <Field label="İade / gönderici adresi" className="sm:col-span-2" error={s?.errors?.returnAddress}><Textarea name="returnAddress" defaultValue={dv('returnAddress')} required className="min-h-16" /></Field>
          </fieldset>

          <fieldset className="grid gap-4 sm:grid-cols-2">
            <legend className="mb-2 text-lg font-semibold">Belgeler</legend>
            <p className="text-sm text-muted sm:col-span-2">PDF, JPG veya PNG; her biri en fazla 8 MB. Belgeler yalnızca onay sürecinde yöneticiler tarafından görüntülenir.</p>
            {docs.map((d) => <Field key={d.type} label={d.label} error={s?.errors?.[`doc_${d.type}`]}><Input name={`doc_${d.type}`} type="file" accept="application/pdf,image/jpeg,image/png" /></Field>)}
          </fieldset>
          <SubmitButton size="lg" pending="Başvuru gönderiliyor…">Başvuruyu gönder</SubmitButton>
        </>
      )}
    </ActionForm>
  );
}
