'use client';

import { ActionForm, SubmitButton } from '@/components/ui/action-form';
import { Field, Input } from '@/components/ui/inputs';
import { adminLoginAction } from '@/app/(site)/auth-actions';

export default function AdminLoginPage() {
  return (
    <div className="mx-auto mt-24 max-w-sm px-4">
      <h1 className="mb-1 text-2xl font-semibold">Yönetici girişi</h1>
      <p className="mb-6 text-sm text-muted">E-posta, şifre ve doğrulama uygulamanızdaki 6 haneli kod (ya da tek kullanımlık kurtarma kodu).</p>
      <ActionForm action={adminLoginAction}>
        {() => (
          <>
            <Field label="E-posta"><Input name="email" type="email" autoComplete="username" required /></Field>
            <Field label="Şifre"><Input name="password" type="password" autoComplete="current-password" required /></Field>
            <Field label="Doğrulama kodu"><Input name="code" autoComplete="one-time-code" required /></Field>
            <SubmitButton pending="Doğrulanıyor…">Giriş yap</SubmitButton>
          </>
        )}
      </ActionForm>
    </div>
  );
}
