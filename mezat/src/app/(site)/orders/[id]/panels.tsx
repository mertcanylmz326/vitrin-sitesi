'use client';

import { ActionForm, SubmitButton } from '@/components/ui/action-form';
import { Field, Input, Select, Textarea } from '@/components/ui/inputs';
import { confirmDeliveryAction, disputeMessageAction, openDisputeAction } from './actions';

export function ConfirmPanel({ orderId }: { orderId: string }) {
  return (
    <ActionForm action={confirmDeliveryAction}>
      {() => (<><input type="hidden" name="orderId" value={orderId} /><SubmitButton pending="Onaylanıyor…">Ürünü teslim aldım, onaylıyorum</SubmitButton><p className="text-xs text-muted">Onayladığınızda ödeme iade süresi sonunda satıcıya aktarılır.</p></>)}
    </ActionForm>
  );
}

export function DisputePanel({ orderId }: { orderId: string }) {
  return (
    <ActionForm action={openDisputeAction}>
      {(s) => (
        <>
          <input type="hidden" name="orderId" value={orderId} />
          <Field label="Sorun nedir?">
            <Select name="reason" required defaultValue="NOT_AS_DESCRIBED">
              <option value="NOT_AS_DESCRIBED">Ürün açıklamaya uymuyor</option><option value="DAMAGED">Hasarlı geldi</option><option value="NOT_RECEIVED">Ürün elime ulaşmadı</option>
              <option value="COUNTERFEIT">Sahte / orijinal değil</option><option value="WRONG_ITEM">Yanlış ürün geldi</option><option value="OTHER">Diğer</option>
            </Select>
          </Field>
          <Field label="Açıklama" error={s?.errors?.description}><Textarea name="description" required minLength={20} maxLength={2000} /></Field>
          <Field label="Talep ettiğiniz iade tutarı (TL)" hint="Boş bırakırsanız tam iade talep etmiş sayılırsınız." error={s?.errors?.requestedRefund}><Input name="requestedRefund" inputMode="decimal" /></Field>
          <Field label="Fotoğraf / belge (isteğe bağlı)" hint="JPG, PNG veya PDF, en çok 8 MB"><Input name="file" type="file" accept="image/jpeg,image/png,application/pdf" /></Field>
          <SubmitButton variant="outline" pending="Gönderiliyor…">İtiraz / iade talebi aç</SubmitButton>
        </>
      )}
    </ActionForm>
  );
}

export function MessageForm({ disputeId, orderId }: { disputeId: string; orderId: string }) {
  return (
    <ActionForm action={disputeMessageAction} resetOnSuccess>
      {() => (
        <>
          <input type="hidden" name="disputeId" value={disputeId} /><input type="hidden" name="orderId" value={orderId} />
          <Field label="Mesajınız"><Textarea name="body" required maxLength={2000} className="min-h-20" /></Field>
          <Field label="Ek (isteğe bağlı)"><Input name="file" type="file" accept="image/jpeg,image/png,application/pdf" /></Field>
          <SubmitButton size="sm" pending="Gönderiliyor…">Gönder</SubmitButton>
        </>
      )}
    </ActionForm>
  );
}
