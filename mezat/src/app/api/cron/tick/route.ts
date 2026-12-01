import { NextResponse } from 'next/server';
import { safeEqual } from '@/lib/crypto';
import { env } from '@/lib/env';
import { runMaintenance } from '@/server/maintenance';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Her dakika çağrılır (Vercel Cron / sistem cron / GitHub Actions). Authorization: Bearer <CRON_SECRET> */
async function handle(req: Request) {
  const got = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? '';
  if (!safeEqual(got, env().CRON_SECRET)) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  return NextResponse.json(await runMaintenance());
}
export { handle as GET, handle as POST };
