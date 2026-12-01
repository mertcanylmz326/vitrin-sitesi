'use client';

import { ActionForm, SubmitButton } from '@/components/ui/action-form';
import { Card, Badge } from '@/components/ui/misc';
import { Field, Input } from '@/components/ui/inputs';
import { resendOtpAction, verifyAction } from '../auth-actions';

export function OtpCard({ channel, label, done }: { channel: 'EMAIL' | 'SMS'; label: string; done: boolean }) {
  return (
    <Card className="p-4">
      <div className="mb-3 flex items-center justify-between">
        <h2 className="font-medium">{label}</h2>
        {done && <Badge tone="ok">Doğrulandı</Badge>}
      </div>
      {!done && (
        <div className="grid gap-3">
          <ActionForm action={verifyAction}>
            {() => (
              <>
                <input type="hidden" name="channel" value={channel} />
                <Field label="Doğrulama kodu"><Input name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} pattern="\d{6}" required /></Field>
                <SubmitButton pending="Doğrulanıyor…">Doğrula</SubmitButton>
              </>
            )}
          </ActionForm>
          <ActionForm action={resendOtpAction}>
            {() => (
              <>
                <input type="hidden" name="channel" value={channel} />
                <SubmitButton variant="ghost" size="sm" pending="Gönderiliyor…">Kodu yeniden gönder</SubmitButton>
              </>
            )}
          </ActionForm>
        </div>
      )}
    </Card>
  );
}
