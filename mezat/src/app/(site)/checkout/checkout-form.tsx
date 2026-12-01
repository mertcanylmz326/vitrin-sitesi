'use client';

import { ActionForm, SubmitButton } from '@/components/ui/action-form';
import { checkoutAction } from './actions';

interface Opt { id: string; label: string }

export function CheckoutForm({ auctionId, delivery, billing }: { auctionId?: string; delivery: Opt[]; billing: Opt[] }) {
  const group = (name: string, title: string, opts: Opt[]) => (
    <fieldset className="grid gap-2">
      <legend className="mb-1 font-medium">{title}</legend>
      {opts.map((o, i) => (
        <label key={o.id} className="flex cursor-pointer items-start gap-3 rounded-lg border border-line bg-surface p-3 has-[:checked]:border-primary">
          <input type="radio" name={name} value={o.id} defaultChecked={i === 0} required className="mt-1" />
          <span className="text-sm">{o.label}</span>
        </label>
      ))}
    </fieldset>
  );
  return (
    <ActionForm action={checkoutAction} className="gap-6">
      {() => (
        <>
          {auctionId && <input type="hidden" name="auction" value={auctionId} />}
          {group('delivery', 'Teslimat adresi', delivery)}
          {group('billing', 'Fatura adresi', billing)}
          <SubmitButton size="lg" pending="Ödeme sayfasına yönlendiriliyor…">Güvenli ödemeye geç</SubmitButton>
        </>
      )}
    </ActionForm>
  );
}
