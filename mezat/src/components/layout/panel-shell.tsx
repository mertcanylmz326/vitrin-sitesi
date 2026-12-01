import Link from 'next/link';
import type { ReactNode } from 'react';
import { signOutAction } from '@/app/(site)/auth-actions';

export interface NavItem { href: string; label: string }

export function PanelShell({ title, nav, user, children }: { title: string; nav: NavItem[]; user: string; children: ReactNode }) {
  return (
    <div className="min-h-screen bg-paper lg:grid lg:grid-cols-[15rem_1fr]">
      <aside className="border-b border-line bg-surface lg:min-h-screen lg:border-b-0 lg:border-r">
        <div className="flex items-center justify-between px-4 py-4 lg:block">
          <Link href="/" className="font-display text-lg font-bold text-primary">Bit Pazarı</Link>
          <p className="text-sm text-muted lg:mt-1">{title}</p>
        </div>
        <nav className="flex gap-1 overflow-x-auto px-2 pb-2 lg:grid lg:px-3" aria-label={title}>
          {nav.map((n) => (
            <Link key={n.href} href={n.href} className="whitespace-nowrap rounded px-3 py-2 text-sm hover:bg-ink/5">{n.label}</Link>
          ))}
        </nav>
        <div className="hidden border-t border-line p-4 text-sm lg:block">
          <p className="truncate text-muted">{user}</p>
          <form action={signOutAction}><button className="mt-1 text-live hover:underline">Çıkış yap</button></form>
        </div>
      </aside>
      <main className="mx-auto w-full max-w-6xl p-4 lg:p-8">{children}</main>
    </div>
  );
}
