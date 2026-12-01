import { NextResponse } from 'next/server';
import { env } from '@/lib/env';
import { finalizeCheckout } from '@/server/payments';

/** Ödeme sağlayıcı tarayıcıyı buraya POST ile döndürür (token). Sonuç sağlayıcıdan sunucu tarafında doğrulanır. */
export async function POST(req: Request) {
  const form = await req.formData().catch(() => null);
  const token = String(form?.get('token') ?? '');
  const to = (q: string) => NextResponse.redirect(`${env().APP_URL}/checkout/result?${q}`, 303);
  if (!token) return to('ok=0');
  try {
    const r = await finalizeCheckout(token);
    return to(`ok=${r.ok ? 1 : 0}${r.groupId ? `&g=${encodeURIComponent(r.groupId)}` : ''}${r.message ? `&m=${encodeURIComponent(r.message)}` : ''}`);
  } catch (e) {
    console.error('payment callback', e);
    return to('ok=0&m=' + encodeURIComponent('Ödeme doğrulanamadı.'));
  }
}
