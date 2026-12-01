'use client';

import { useEffect, useState } from 'react';
import { cn } from '@/lib/utils';

export function formatRemaining(ms: number): string {
  if (ms <= 0) return '00:00:00';
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const p = (n: number) => String(n).padStart(2, '0');
  return d > 0 ? `${d} gün ${p(h)}:${p(m)}:${p(s % 60)}` : `${p(h)}:${p(m)}:${p(s % 60)}`;
}

/** Liste kartlarındaki basit geri sayım (kesin süre canlı odada sunucudan senkronlanır). */
export function Countdown({ to, className }: { to: string; className?: string }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const left = now === null ? null : new Date(to).getTime() - now;
  return (
    <span className={cn('tnum', left !== null && left < 60_000 && left > 0 && 'text-live', className)} suppressHydrationWarning>
      {left === null ? '--:--:--' : formatRemaining(left)}
    </span>
  );
}
