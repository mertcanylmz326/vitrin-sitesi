'use client';

import { ActionForm, SubmitButton } from '@/components/ui/action-form';
import { Field, Input } from '@/components/ui/inputs';
import { requestPayoutAction } from './actions';

export function PayoutForm() {
  return (
    <ActionForm action={requestPayoutAction} className="max-w-sm">
      {() => (<><Field label="Çekilecek tutar (TL)" hint="Boş bırakırsanız tüm bakiye çekilir."><Input name="amount" inputMode="decimal" /></Field><SubmitButton>Çekim talebi oluştur</SubmitButton></>)}
    </ActionForm>
  );
}
