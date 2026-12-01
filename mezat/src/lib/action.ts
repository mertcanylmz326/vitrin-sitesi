import { z } from 'zod';

export type ActionState = { ok: boolean; message?: string; errors?: Record<string, string[] | undefined>; data?: Record<string, unknown> } | null;

export const ok = (message?: string, data?: Record<string, unknown>): ActionState => ({ ok: true, message, data });
export const fail = (message: string, errors?: Record<string, string[] | undefined>): ActionState => ({ ok: false, message, errors });
export const zodFail = (e: z.ZodError): ActionState => fail('Formda düzeltilmesi gereken alanlar var.', e.flatten().fieldErrors);

export const str = (fd: FormData, k: string): string => String(fd.get(k) ?? '').trim();
export const optStr = (fd: FormData, k: string): string | undefined => {
  const v = str(fd, k);
  return v === '' ? undefined : v;
};
