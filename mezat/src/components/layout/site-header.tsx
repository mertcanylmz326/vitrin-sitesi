import Link from 'next/link';
import { getCurrentUser } from '@/lib/rbac';
import { prisma } from '@/lib/db';
import { signOutAction } from '@/app/(site)/auth-actions';
import { LinkButton } from '../ui/button';

export async function SiteHeader() {
  const user = await getCurrentUser();
  const cartCount = user ? await prisma.cartItem.count({ where: { userId: user.id } }) : 0;
  return (
    <header className="sticky top-0 z-30 border-b border-line bg-surface/95 backdrop-blur">
      <div className="mx-auto flex h-16 max-w-6xl items-center gap-6 px-4">
        <Link href="/" className="font-display text-xl font-bold text-primary">Bit Pazarı</Link>
        <nav className="hidden gap-5 text-sm sm:flex" aria-label="Ana menü">
          <Link href="/auctions" className="hover:text-primary">Mezatlar</Link>
          <Link href="/browse?type=FIXED_PRICE" className="hover:text-primary">Hemen Al</Link>
          <Link href="/browse" className="hover:text-primary">Keşfet</Link>
        </nav>
        <form action="/browse" className="ml-auto hidden max-w-xs flex-1 md:block">
          <input name="q" placeholder="Ürün ara" aria-label="Ürün ara" className="h-9 w-full rounded border border-line bg-paper px-3 text-sm" />
        </form>
        <div className="ml-auto flex items-center gap-2 md:ml-0">
          {user ? (
            <>
              <Link href="/cart" className="rounded px-3 py-2 text-sm hover:bg-ink/5">Sepet{cartCount > 0 && <span className="tnum ml-1 rounded bg-primary px-1.5 text-xs text-primary-fg">{cartCount}</span>}</Link>
              <Link href="/orders" className="rounded px-3 py-2 text-sm hover:bg-ink/5">Siparişlerim</Link>
              {user.role === 'SELLER' || user.sellerProfile ? (
                <Link href="/seller" className="rounded px-3 py-2 text-sm hover:bg-ink/5">Mağazam</Link>
              ) : (
                <Link href="/seller/apply" className="rounded px-3 py-2 text-sm hover:bg-ink/5">Satıcı ol</Link>
              )}
              <Link href="/account" className="rounded px-3 py-2 text-sm hover:bg-ink/5">{user.name ?? 'Hesabım'}</Link>
              <form action={signOutAction}><button className="rounded px-3 py-2 text-sm text-muted hover:bg-ink/5">Çıkış</button></form>
            </>
          ) : (
            <>
              <LinkButton href="/login" variant="ghost">Giriş yap</LinkButton>
              <LinkButton href="/register">Üye ol</LinkButton>
            </>
          )}
        </div>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="mt-16 border-t border-line bg-surface">
      <div className="mx-auto flex max-w-6xl flex-wrap justify-between gap-4 px-4 py-8 text-sm text-muted">
        <p>© {new Date().getFullYear()} Bit Pazarı. Tüm fiyatlara KDV dahildir.</p>
        <nav className="flex gap-4" aria-label="Alt menü">
          <Link href="/legal/mesafeli-satis">Mesafeli satış sözleşmesi</Link>
          <Link href="/legal/kvkk">KVKK aydınlatma metni</Link>
          <Link href="/legal/mezat-kurallari">Mezat kuralları</Link>
        </nav>
      </div>
    </footer>
  );
}
