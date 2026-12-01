'use client';

import { useEffect, useState } from 'react';
import { io } from 'socket.io-client';
import { formatRemaining } from '@/components/shop/countdown';
import { Card } from '@/components/ui/misc';
import { formatTRY } from '@/lib/format';
import { C2S, S2C, type Ack, type BidView, type Snapshot } from '@/lib/realtime-protocol';
import { cn } from '@/lib/utils';

/** Satıcı kontrol ekranı: canlı izleme (fiyat, süre, teklif akışı). */
export function SellerLiveControl({ auctionId, realtimeUrl, initial }: { auctionId: string; realtimeUrl: string; initial: Snapshot }) {
  const [snap, setSnap] = useState(initial);
  const [bids, setBids] = useState<BidView[]>([]);
  const [offset, setOffset] = useState(0);
  const [, setTick] = useState(0);
  const [online, setOnline] = useState(false);

  useEffect(() => {
    let closed = false;
    const sock = io(realtimeUrl, { transports: ['websocket'] }); // izleyici (token'sız): yalnızca okuma
    const sync = (s: Snapshot) => { setSnap(s); setOffset(new Date(s.serverTime).getTime() - Date.now()); };
    sock.on('connect', () => {
      setOnline(true);
      sock.emit(C2S.JOIN, { auctionId }, (r: Ack<{ snapshot: Snapshot; recentBids: BidView[] }>) => { if (!closed && r.ok) { sync(r.snapshot); setBids(r.recentBids); } });
    });
    sock.on('disconnect', () => setOnline(false));
    sock.on(S2C.STATE, (s: Snapshot) => s.id === auctionId && sync(s));
    sock.on(S2C.BID, (p: { auctionId: string; bid: BidView }) => p.auctionId === auctionId && setBids((b) => [p.bid, ...b.filter((x) => x.id !== p.bid.id)].slice(0, 50)));
    sock.on(S2C.ENDED, (s: Snapshot) => s.id === auctionId && sync(s));
    sock.on(S2C.STARTED, (s: Snapshot) => s.id === auctionId && sync(s));
    const t = setInterval(() => setTick((x) => x + 1), 500);
    return () => { closed = true; clearInterval(t); sock.disconnect(); };
  }, [auctionId, realtimeUrl]);

  const left = new Date(snap.endsAt).getTime() - (Date.now() + offset);
  const live = snap.status === 'LIVE' && left > 0;
  return (
    <div className="grid gap-4 md:grid-cols-[1fr_20rem]">
      <div className="grid gap-4 sm:grid-cols-2">
        <Card className="p-5"><p className="text-sm text-muted">Kalan süre</p><p className={cn('tnum font-display text-4xl font-bold', live && left < 10_000 && 'text-live')}>{snap.status === 'SCHEDULED' ? 'Başlamadı' : live ? formatRemaining(left) : 'Bitti'}</p><p className="mt-1 text-xs text-muted">{online ? 'Canlı bağlı' : 'Bağlantı yok'} · {snap.extensionCount} uzatma</p></Card>
        <Card className="p-5"><p className="text-sm text-muted">Güncel fiyat</p><p className="tnum font-display text-4xl font-bold text-brass">{formatTRY(snap.currentPrice)}</p><p className="mt-1 text-xs text-muted">{snap.bidCount} teklif · önde: {snap.leaderTag ?? '-'}</p></Card>
      </div>
      <Card className="max-h-96 overflow-y-auto p-4">
        <h2 className="mb-2 font-medium">Teklif akışı</h2>
        {bids.length === 0 ? <p className="text-sm text-muted">Henüz teklif yok.</p> : <ol className="divide-y divide-line/60 text-sm">{bids.map((b) => <li key={b.id} className="flex justify-between py-1.5"><span>{b.bidderTag}</span><span className="tnum font-medium">{formatTRY(b.amount)}</span></li>)}</ol>}
      </Card>
    </div>
  );
}
