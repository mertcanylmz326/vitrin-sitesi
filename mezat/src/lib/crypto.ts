import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { env } from './env';

const key = () => {
  const k = Buffer.from(env().FIELD_ENCRYPTION_KEY, 'base64');
  if (k.length !== 32) throw new Error('FIELD_ENCRYPTION_KEY 32 bayt (base64) olmalı');
  return k;
};

/** AES-256-GCM. Format: v1.<iv>.<tag>.<ciphertext> (base64url) */
export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.');
}

export function decrypt(payload: string): string {
  const [v, iv, tag, ct] = payload.split('.');
  if (v !== 'v1' || !iv || !tag || !ct) throw new Error('Geçersiz şifreli veri');
  const d = createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64url'));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
}

/** Arama/eşleştirme için deterministik HMAC (geri çözülemez). */
export const hmac = (value: string): string => createHmac('sha256', env().HASH_KEY).update(value).digest('hex');

export const sha256 = (buf: Buffer | string): string => createHash('sha256').update(buf).digest('hex');

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export const randomDigits = (n = 6): string => Array.from({ length: n }, () => randomInt(0, 10)).join('');
export const randomToken = (bytes = 24): string => randomBytes(bytes).toString('base64url');
