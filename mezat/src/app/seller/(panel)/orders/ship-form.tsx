'use client';

import { ActionForm, SubmitButton } from '@/components/ui/action-form';
import { Select } from '@/components/ui/inputs';
import { shipOrderAction } from './actions';

export function ShipForm({ orderId, carriers }: { orderId: string; carriers: { code: string; name: string }[] }) {
  return (
    <ActionForm action={shipOrderAction} className="min-w-44 gap-2">
      {() => (
        <>
          <input type="hidden" name="orderId" value={orderId} />
          <Select name="carrier" aria-label="Kargo firması" className="h-9">{carriers.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}</Select>
          <SubmitButton size="sm" pending="Oluşturuluyor…">Kargo barkodu oluştur</SubmitButton>
        </>
      )}
    </ActionForm>
  );
}
