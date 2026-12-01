import { headers } from 'next/headers';

export function clientIp(): string {
  const h = headers();
  if (process.env.TRUST_PROXY === 'true') {
    const xff = h.get('x-forwarded-for')?.split(',')[0]?.trim();
    if (xff) return xff;
  }
  return h.get('x-real-ip') ?? '127.0.0.1';
}
