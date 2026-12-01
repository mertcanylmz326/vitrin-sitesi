'use client';

import { useState } from 'react';
import { ActionForm, SubmitButton } from '@/components/ui/action-form';
import { Field, Input, Select } from '@/components/ui/inputs';
import { addAddressAction } from './actions';

export function AddressForm() {
  const [type, setType] = useState<'DELIVERY' | 'BILLING'>('DELIVERY');
  const [ct, setCt] = useState<'INDIVIDUAL' | 'CORPORATE'>('INDIVIDUAL');
  return (
    <ActionForm action={addAddressAction} resetOnSuccess className="sm:grid-cols-2">
      {(s) => (
        <>
          <Field label="Adres türü"><Select name="type" value={type} onChange={(e) => setType(e.target.value as 'DELIVERY' | 'BILLING')}><option value="DELIVERY">Teslimat adresi</option><option value="BILLING">Fatura adresi</option></Select></Field>
          <Field label="Adres adı" hint="Ev, iş…" error={s?.errors?.title}><Input name="title" required /></Field>
          <Field label="Ad soyad" error={s?.errors?.fullName}><Input name="fullName" required /></Field>
          <Field label="Cep telefonu" error={s?.errors?.phone}><Input name="phone" type="tel" required /></Field>
          <Field label="İl" error={s?.errors?.city}><Input name="city" required /></Field>
          <Field label="İlçe" error={s?.errors?.district}><Input name="district" required /></Field>
          <Field label="Mahalle"><Input name="neighborhood" /></Field>
          <Field label="Posta kodu"><Input name="postalCode" inputMode="numeric" /></Field>
          <Field label="Açık adres" className="sm:col-span-2" error={s?.errors?.addressLine}><Input name="addressLine" required /></Field>
          {type === 'BILLING' && (
            <>
              <Field label="Fatura türü"><Select name="customerType" value={ct} onChange={(e) => setCt(e.target.value as 'INDIVIDUAL' | 'CORPORATE')}><option value="INDIVIDUAL">Bireysel (T.C. Kimlik No)</option><option value="CORPORATE">Kurumsal (Vergi No)</option></Select></Field>
              {ct === 'INDIVIDUAL' ? (
                <Field label="T.C. Kimlik No" hint="Fatura için gereklidir; şifrelenerek saklanır." error={s?.errors?.tckn}><Input name="tckn" inputMode="numeric" maxLength={11} /></Field>
              ) : (
                <>
                  <Field label="Şirket unvanı"><Input name="companyName" /></Field>
                  <Field label="Vergi dairesi"><Input name="taxOffice" /></Field>
                  <Field label="Vergi numarası" error={s?.errors?.taxNumber}><Input name="taxNumber" inputMode="numeric" maxLength={10} /></Field>
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="isEInvoiceTaxpayer" /> e-Fatura mükellefiyim</label>
                </>
              )}
            </>
          )}
          <div className="sm:col-span-2"><SubmitButton>Adresi kaydet</SubmitButton></div>
        </>
      )}
    </ActionForm>
  );
}
