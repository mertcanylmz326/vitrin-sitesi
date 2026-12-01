import { SignJWT } from 'jose';
import { env } from '@/lib/env';
import { getCurrentUser } from '@/lib/rbac';

export const dynamic = 'force-dynamic';

/** WebSocket'e bağlanmadan önce çağrılır; 15 dk ömürlü token döner. Rol/durum DB'den okunur. */
export async function GET() {
  const user = await getCurrentUser();
  if (!user || user.status !== 'ACTIVE') return Response.json({ error: 'unauthorized' }, { status: 401 });
  const e = env();
  const token = await new SignJWT({ role: user.role })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(user.id)
    .setIssuer(e.REALTIME_JWT_ISSUER)
    .setAudience(e.REALTIME_JWT_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime('15m')
    .sign(new TextEncoder().encode(e.REALTIME_JWT_SECRET));
  return Response.json({ token }, { headers: { 'Cache-Control': 'no-store' } });
}
