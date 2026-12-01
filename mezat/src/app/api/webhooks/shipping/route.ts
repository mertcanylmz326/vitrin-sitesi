import { createHmac } from 'node:crypto';
import { ShipmentStatus } from '@prisma/client';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { safeEqual } from '@/lib/crypto';
import { env } from '@/lib/env';
import { applyShipmentEvent } from '@/server/shipping';

const body = z.object({
  trackingNumber: z.string().min(5).max(40),
  status: z.nativeEnum(ShipmentStatus),
  description: z.string().max(200).optional(),
  location: z.string().max(100).optional(),
  at: z.string().datetime().optional(),
});

/** Kargo firması durum bildirimi. İmza: x-signature = HMAC-SHA256(ham gövde, SHIPPING_WEBHOOK_SECRET) hex. */
export async function POST(req: Request) {
  const raw = await req.text();
  const sig = req.headers.get('x-signature') ?? '';
  const expected = createHmac('sha256', env().SHIPPING_WEBHOOK_SECRET).update(raw).digest('hex');
  if (!safeEqual(sig, expected)) return NextResponse.json({ error: 'invalid signature' }, { status: 401 });
  const p = body.safeParse(JSON.parse(raw));
  if (!p.success) return NextResponse.json({ error: 'invalid payload' }, { status: 400 });
  try {
    await applyShipmentEvent({ ...p.data, at: p.data.at ? new Date(p.data.at) : undefined });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return NextResponse.json({ error: String(e instanceof Error ? e.message : e) }, { status: 422 });
  }
}
