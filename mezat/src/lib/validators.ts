import { z } from 'zod';

/** T.C. Kimlik No algoritması */
export function isValidTckn(v: string): boolean {
  if (!/^[1-9]\d{10}$/.test(v)) return false;
  const d = v.split('').map(Number) as number[];
  const odd = d[0]! + d[2]! + d[4]! + d[6]! + d[8]!;
  const even = d[1]! + d[3]! + d[5]! + d[7]!;
  const d10 = (((odd * 7 - even) % 10) + 10) % 10;
  const d11 = d.slice(0, 10).reduce((a, b) => a + b, 0) % 10;
  return d[9] === d10 && d[10] === d11;
}

/** 10 haneli Vergi Kimlik No algoritması */
export function isValidVkn(v: string): boolean {
  if (!/^\d{10}$/.test(v)) return false;
  const d = v.split('').map(Number) as number[];
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    const tmp = (d[i]! + (9 - i)) % 10;
    const p = (tmp * 2 ** (9 - i)) % 9;
    sum += tmp !== 0 && p === 0 ? 9 : p;
  }
  return (10 - (sum % 10)) % 10 === d[9];
}

/** TR IBAN: 26 karakter, mod-97 */
export function isValidIban(raw: string): boolean {
  const v = raw.replace(/\s+/g, '').toUpperCase();
  if (!/^TR\d{24}$/.test(v)) return false;
  const rearranged = v.slice(4) + v.slice(0, 4);
  const numeric = rearranged.replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let rem = 0;
  for (const ch of numeric) rem = (rem * 10 + Number(ch)) % 97;
  return rem === 1;
}

export const normalizePhone = (v: string): string => {
  const d = v.replace(/\D/g, '');
  if (d.startsWith('90') && d.length === 12) return '+' + d;
  if (d.startsWith('0') && d.length === 11) return '+9' + d;
  if (d.length === 10) return '+90' + d;
  return v;
};

export const phoneSchema = z.string().transform(normalizePhone).refine((v) => /^\+905\d{9}$/.test(v), 'Geçerli bir cep telefonu girin (5xx xxx xx xx)');
export const passwordSchema = z
  .string()
  .min(10, 'Şifre en az 10 karakter olmalı')
  .max(128)
  .refine((v) => /[a-zA-ZçğıöşüÇĞİÖŞÜ]/.test(v) && /\d/.test(v), 'Şifre en az bir harf ve bir rakam içermeli');
export const moneySchema = z.string().regex(/^\d{1,10}([.,]\d{1,2})?$/, 'Geçerli bir tutar girin').transform((v) => v.replace(',', '.'));
