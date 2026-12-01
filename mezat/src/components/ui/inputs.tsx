import type { InputHTMLAttributes, ReactNode, SelectHTMLAttributes, TextareaHTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

const field = 'w-full rounded border border-line bg-surface px-3 text-sm text-ink placeholder:text-muted/70 focus-visible:border-primary';

export const Input = ({ className, ...p }: InputHTMLAttributes<HTMLInputElement>) => <input className={cn(field, 'h-10', className)} {...p} />;
export const Textarea = ({ className, ...p }: TextareaHTMLAttributes<HTMLTextAreaElement>) => <textarea className={cn(field, 'min-h-24 py-2', className)} {...p} />;
export const Select = ({ className, ...p }: SelectHTMLAttributes<HTMLSelectElement>) => <select className={cn(field, 'h-10', className)} {...p} />;

export function Field({ label, hint, error, children, className }: { label: string; hint?: string; error?: string[]; children: ReactNode; className?: string }) {
  return (
    <label className={cn('grid gap-1.5', className)}>
      <span className="text-sm font-medium">{label}</span>
      {children}
      {hint && !error?.length && <span className="text-xs text-muted">{hint}</span>}
      {error?.map((e) => (
        <span key={e} className="text-xs text-live" role="alert">{e}</span>
      ))}
    </label>
  );
}
