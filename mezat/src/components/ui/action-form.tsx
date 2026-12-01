'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { useFormState, useFormStatus } from 'react-dom';
import type { ActionState } from '@/lib/action';
import { cn } from '@/lib/utils';
import { Button } from './button';

export function SubmitButton({ children, pending, variant = 'primary', size = 'md', className }: { children: ReactNode; pending?: string; variant?: 'primary' | 'outline' | 'danger' | 'ghost' | 'live'; size?: 'sm' | 'md' | 'lg'; className?: string }) {
  const { pending: p } = useFormStatus();
  return (
    <Button type="submit" variant={variant} size={size} disabled={p} className={className}>
      {p ? pending ?? 'Kaydediliyor…' : children}
    </Button>
  );
}

/** Sunucu aksiyonu + sonuç mesajı. Alan hataları `errors` ile geri döner (Field bileşenine verilir). */
export function ActionForm({
  action, children, className, resetOnSuccess = false,
}: {
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
  children: (state: ActionState) => ReactNode;
  className?: string;
  resetOnSuccess?: boolean;
}) {
  const [state, formAction] = useFormState(action, null as ActionState);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok && resetOnSuccess) ref.current?.reset();
  }, [state, resetOnSuccess]);
  return (
    <form ref={ref} action={formAction} className={cn('grid gap-4', className)}>
      {children(state)}
      {state?.message && (
        <p role="status" className={cn('rounded px-3 py-2 text-sm', state.ok ? 'bg-ok/10 text-ok' : 'bg-live/10 text-live')}>
          {state.message}
        </p>
      )}
    </form>
  );
}

/** Tek tıklık aksiyon (onaylı). Onay metni verilirse tarayıcı onayı ister. */
export function ConfirmForm({ action, confirm, children, className }: { action: (fd: FormData) => Promise<void>; confirm?: string; children: ReactNode; className?: string }) {
  return (
    <form
      action={action}
      className={className}
      onSubmit={(e) => {
        if (confirm && !window.confirm(confirm)) e.preventDefault();
      }}
    >
      {children}
    </form>
  );
}
