'use client';

import { ActionForm, SubmitButton } from '@/components/ui/action-form';
import { Field, Input } from '@/components/ui/inputs';
import { updateStreamAction } from '../actions';

export function StreamForm({ id, url }: { id: string; url: string }) {
  return (
    <ActionForm action={updateStreamAction} className="max-w-md">
      {() => (<><input type="hidden" name="id" value={id} /><Field label="Yayın bağlantısı"><Input name="streamUrl" type="url" defaultValue={url} /></Field><SubmitButton size="sm">Kaydet</SubmitButton></>)}
    </ActionForm>
  );
}
