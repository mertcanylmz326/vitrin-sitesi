import { jwtVerify } from 'jose';
import { config } from './config';

const secret = new TextEncoder().encode(config.REALTIME_JWT_SECRET);

export interface Claims { sub: string; role: 'CUSTOMER' | 'SELLER' | 'ADMIN'; exp: number }

/** Next.js /api/realtime/token ile üretilen, 15 dk ömürlü HS256 token. */
export async function verifyToken(token: string): Promise<Claims> {
  const { payload } = await jwtVerify(token, secret, {
    issuer: config.REALTIME_JWT_ISSUER,
    audience: config.REALTIME_JWT_AUDIENCE,
    algorithms: ['HS256'],
  });
  if (!payload.sub || typeof payload.exp !== 'number') throw new Error('bad claims');
  return { sub: payload.sub, role: payload.role as Claims['role'], exp: payload.exp };
}
