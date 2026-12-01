'use client';

import Link from 'next/link';
import { ActionForm, SubmitButton } from '@/components/ui/action-form';
import { Field, Input } from '@/components/ui/inputs';
import { registerAction } from '../auth-actions';

export default function RegisterPage() {
  return (
    <div className="mx-auto max-w-md">
      <h1 className="mb-1 text-2xl font-semibold">Üye ol</h1>
      <p className="mb-6 text-sm text-muted">Teklif verebilmek için e-posta ve cep telefonunuzu doğrulamanız gerekir.</p>
      <ActionForm action={registerAction}>
        {(s) => (
          <>
            <Field label="Ad soyad" error={s?.errors?.name}><Input name="name" autoComplete="name" required /></Field>
            <Field label="E-posta" error={s?.errors?.email}><Input name="email" type="email" autoComplete="email" required /></Field>
            <Field label="Cep telefonu" hint="5xx xxx xx xx" error={s?.errors?.phone}><Input name="phone" type="tel" autoComplete="tel" required /></Field>
            <Field label="Şifre" hint="En az 10 karakter, harf ve rakam içermeli" error={s?.errors?.password}><Input name="password" type="password" autoComplete="new-password" required /></Field>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" name="consent" className="mt-1" required />
              <span><Link href="/legal/uyelik" className="underline">Üyelik sözleşmesini</Link> ve <Link href="/legal/kvkk" className="underline">KVKK aydınlatma metnini</Link> okudum, onaylıyorum.</span>
            </label>
            {s?.errors?.consent && <p className="text-xs text-live" role="alert">{s.errors.consent[0]}</p>}
            <SubmitButton pending="Hesap oluşturuluyor…">Hesap oluştur</SubmitButton>
          </>
        )}
      </ActionForm>
    </div>
  );
}
