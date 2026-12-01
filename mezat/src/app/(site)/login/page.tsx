'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { ActionForm, SubmitButton } from '@/components/ui/action-form';
import { Field, Input } from '@/components/ui/inputs';
import { loginAction } from '../auth-actions';

function Form() {
  const next = useSearchParams().get('next') ?? '/';
  return (
    <ActionForm action={loginAction}>
      {() => (
        <>
          <input type="hidden" name="next" value={next} />
          <Field label="E-posta"><Input name="email" type="email" autoComplete="email" required /></Field>
          <Field label="Şifre"><Input name="password" type="password" autoComplete="current-password" required /></Field>
          <SubmitButton pending="Giriş yapılıyor…">Giriş yap</SubmitButton>
        </>
      )}
    </ActionForm>
  );
}

export default function LoginPage() {
  return (
    <div className="mx-auto max-w-sm">
      <h1 className="mb-6 text-2xl font-semibold">Giriş yap</h1>
      <Suspense><Form /></Suspense>
      <p className="mt-4 text-sm text-muted">Hesabınız yok mu? <Link href="/register" className="text-primary underline">Üye olun</Link></p>
    </div>
  );
}
