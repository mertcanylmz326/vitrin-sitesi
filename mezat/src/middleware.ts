import NextAuth from 'next-auth';
import { NextResponse } from 'next/server';
import { authConfig } from '@/lib/auth.config';

const { auth } = NextAuth(authConfig);

const allowed = (process.env.ADMIN_ALLOWED_IPS ?? '').split(',').map((s) => s.trim()).filter(Boolean);

function clientIp(req: Parameters<Parameters<typeof auth>[0]>[0]): string {
  if (process.env.TRUST_PROXY === 'true') {
    const xff = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
    if (xff) return xff;
  }
  return req.ip ?? '';
}

/**
 * Kaba rota koruması. Asıl yetkilendirme sayfa/aksiyon içinde DB'ye göre yapılır (rbac.ts).
 *  - /admin/*: IP izin listesi (doluysa) + JWT'de ADMIN rolü
 *  - korumalı müşteri/satıcı yolları: oturum şart
 */
export default auth((req) => {
  const { pathname } = req.nextUrl;
  const role = req.auth?.user?.role;

  if (pathname.startsWith('/admin')) {
    if (allowed.length > 0 && !allowed.includes(clientIp(req))) {
      return new NextResponse('Not found', { status: 404 }); // varlığını da gizle
    }
    if (pathname !== '/admin/login' && role !== 'ADMIN') {
      return NextResponse.redirect(new URL('/admin/login', req.url));
    }
    return NextResponse.next();
  }

  const needsLogin = ['/account', '/cart', '/checkout', '/orders', '/seller', '/pay'].some((p) => pathname.startsWith(p));
  if (needsLogin && !req.auth) {
    const url = new URL('/login', req.url);
    url.searchParams.set('next', pathname);
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
});

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|api/).*)'],
};
