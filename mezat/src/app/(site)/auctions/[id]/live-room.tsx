'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { formatRemaining } from '@/components/shop/countdown';
import { Button, LinkButton } from '@/components/ui/button';
import { Badge, Card } from '@/components/ui/misc';
import { Field, Input } from '@/components/ui/inputs';
import { formatTRY } from '@/lib/format';
import { C2S, S2C, type Ack, type BidView, type Snapshot } from '@/lib/realtime-protocol';
import { cn } from '@/lib/utils';

interface Props {
  auctionId: string; realtimeUrl: string; loggedIn: boolean; canBid: boolean; isWinner: boolean; startsAt: string;
  initial: Snapshot; minIncrement: string; sellerName: string; verifyNeeded: boolean;
}
type Conn = 'connecting' | 'live' | 'offline';
const num = (s: string) => Number(s);

export function LiveRoom({ auctionId, realtimeUrl, loggedIn, canBid, isWinner, startsAt, initial, minIncrement, sellerName, verifyNeeded }: Props) {
  const [snap, setSnap] = useState<Snapshot>(initial);
  const [bids, setBids] = useState<BidView[]>([]);
  const [me, setMe] = useState<{ isLeader: boolean; proxyMax: string | null } | null>(null);
  const [conn, setConn] = useState<Conn>('connecting');
  const [offset, setOffset] = useState(0); // sunucu saati - yerel saat (ms)
  const [tick, setTick] = useState(0);
  const [amount, setAmount] = useState(initial.minNextBid);
  const [maxAmount, setMaxAmount] = useState('');
  const [useProxy, setUseProxy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [flash, setFlash] = useState(0);
  const [extendedAt, setExtendedAt] = useState(0);
  const [busy, setBusy] = useState(false);
  const socketRef = useRef<Socket | null>(null);
  const keyRef = useRef<string | null>(null);
  const touchedAmount = useRef(false);

  const syncClock = useCallback((serverTime: string, sentAt?: number) => {
    const received = Date.now();
    const mid = sentAt ? (sentAt + received) / 2 : received; // RTT/2 düzeltmesi
    setOffset(new Date(serverTime).getTime() - mid);
  }, []);

  const applySnap = useCallback((s: Snapshot) => {
    setSnap(s);
    setFlash((f) => f + 1);
    if (!touchedAmount.current) setAmount(s.minNextBid);
    syncClock(s.serverTime);
  }, [syncClock]);

  useEffect(() => {
    let closed = false;
    let socket: Socket | null = null;

    async function fetchToken(): Promise<string | undefined> {
      if (!loggedIn) return undefined;
      const r = await fetch('/api/realtime/token', { cache: 'no-store' }).catch(() => null);
      return r?.ok ? ((await r.json()) as { token: string }).token : undefined;
    }

    async function connect() {
      const token = await fetchToken();
      if (closed) return;
      socket = io(realtimeUrl, { auth: token ? { token } : {}, transports: ['websocket'], reconnectionDelayMax: 3000 });
      socketRef.current = socket;
      socket.on('connect', () => {
        setConn('live');
        const t0 = Date.now();
        socket!.emit(C2S.SYNC, (r: { serverTime: string }) => r?.serverTime && syncClock(r.serverTime, t0));
        socket!.emit(C2S.JOIN, { auctionId }, (r: Ack<{ snapshot: Snapshot; recentBids: BidView[]; me: { isLeader: boolean; proxyMax: string | null } | null }>) => {
          if (!r.ok) return setMsg({ ok: false, text: r.message });
          applySnap(r.snapshot);
          setBids(r.recentBids);
          setMe(r.me);
        });
      });
      socket.on('disconnect', () => setConn('offline'));
      socket.on('connect_error', async (e) => {
        if (e.message === 'UNAUTHORIZED') {
          const t = await fetchToken();
          if (t && socket) { socket.auth = { token: t }; socket.connect(); }
        }
        setConn('offline');
      });
      socket.on(S2C.STATE, (s: Snapshot) => { if (s.id === auctionId) applySnap(s); });
      socket.on(S2C.BID, (p: { auctionId: string; bid: BidView }) => {
        if (p.auctionId === auctionId) setBids((b) => (b.some((x) => x.id === p.bid.id) ? b : [p.bid, ...b].slice(0, 50)));
      });
      socket.on(S2C.EXTENDED, () => setExtendedAt(Date.now()));
      socket.on(S2C.OUTBID, () => { setMe((m) => (m ? { ...m, isLeader: false } : m)); setMsg({ ok: false, text: 'Teklifiniz geçildi.' }); });
      socket.on(S2C.STARTED, (s: Snapshot) => { if (s.id === auctionId) applySnap(s); });
      socket.on(S2C.ENDED, (s: Snapshot) => { if (s.id === auctionId) applySnap(s); });
    }
    void connect();
    return () => { closed = true; socket?.emit(C2S.LEAVE, { auctionId }); socket?.disconnect(); };
  }, [auctionId, realtimeUrl, loggedIn, applySnap, syncClock]);

  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 250);
    return () => clearInterval(t);
  }, []);

  const nowServer = Date.now() + offset;
  const preStart = snap.status === 'SCHEDULED';
  const live = snap.status === 'LIVE';
  const target = preStart ? new Date(startsAt).getTime() : new Date(snap.endsAt).getTime();
  const left = target - nowServer;
  const ended = !preStart && (!live || left <= 0);
  const urgent = live && left > 0 && left <= 10_000;
  void tick;

  function place(confirmHigh = false) {
    const socket = socketRef.current;
    if (!socket || busy) return;
    setBusy(true);
    setMsg(null);
    keyRef.current ??= crypto.randomUUID(); // aynı deneme tekrar gönderilirse sunucuda çift teklif oluşmaz
    socket.timeout(8000).emit(
      C2S.BID,
      { auctionId, amount, ...(useProxy && maxAmount ? { maxAmount } : {}), idempotencyKey: keyRef.current, ...(confirmHigh ? { confirmHighAmount: true } : {}) },
      async (err: Error | null, r: Ack<{ kind: string; youAreLeading: boolean; snapshot: Snapshot }>) => {
        setBusy(false);
        if (err) return setMsg({ ok: false, text: 'Bağlantı yavaş. Teklifiniz iletilmiş olabilir; geçmişi kontrol edip tekrar deneyin.' });
        if (r.ok) {
          keyRef.current = null;
          touchedAmount.current = false;
          setMe({ isLeader: r.youAreLeading, proxyMax: useProxy && maxAmount ? maxAmount : me?.proxyMax ?? null });
          setMsg({ ok: r.youAreLeading, text: r.kind === 'MAX_UPDATED' ? 'Maksimum teklifiniz güncellendi.' : r.youAreLeading ? 'Teklifiniz geçerli: en yüksek teklif sizde.' : 'Teklifiniz verildi ancak başka birinin otomatik teklifi daha yüksekti.' });
          return;
        }
        if (r.code === 'AMOUNT_UNUSUALLY_HIGH') {
          if (window.confirm(`${formatTRY(amount)} tutarı mevcut fiyatın çok üzerinde. Emin misiniz?`)) return place(true);
          keyRef.current = null;
          return;
        }
        if (r.code === 'AUTH_EXPIRED') {
          const t = await fetch('/api/realtime/token', { cache: 'no-store' }).then((x) => x.json()).catch(() => null);
          if (t?.token) { socket.auth = { token: t.token }; socket.disconnect().connect(); setMsg({ ok: false, text: 'Oturum yenilendi, teklifi tekrar gönderin.' }); return; }
        }
        keyRef.current = null;
        if (r.code === 'BID_TOO_LOW' && r.data?.minNextBid) setAmount(String(r.data.minNextBid));
        setMsg({ ok: false, text: r.message });
      },
    );
  }

  const step = num(minIncrement);
  const quick = [num(snap.minNextBid), num(snap.minNextBid) + step, num(snap.minNextBid) + step * 4].map((n) => n.toFixed(2));

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_22rem]">
      <section aria-label="Mezat durumu" className="space-y-4">
        <Card className={cn('p-6', urgent && 'border-live')}>
          <div className="mb-4 flex items-center justify-between">
            {preStart ? <Badge tone="primary">Yakında başlıyor</Badge> : live && left > 0 ? <Badge tone="live">Canlı</Badge> : <Badge>Sona erdi</Badge>}
            <span className={cn('text-xs', conn === 'live' ? 'text-ok' : 'text-warn')}>{conn === 'live' ? 'Bağlı' : conn === 'connecting' ? 'Bağlanıyor…' : 'Bağlantı koptu, yeniden deneniyor…'}</span>
          </div>
          <p className="text-sm text-muted">{preStart ? 'Başlangıca kalan' : ended ? 'Mezat kapandı' : 'Kalan süre'}</p>
          <p className={cn('tnum font-display text-6xl font-bold tracking-tight md:text-7xl', urgent && 'text-live', urgent && 'bump')} key={urgent ? Math.ceil(left / 1000) : 'n'} aria-hidden>
            {ended ? '00:00:00' : formatRemaining(left)}
          </p>
          <p className="sr-only" aria-live="polite">{urgent ? `${Math.ceil(left / 1000)} saniye kaldı` : ''}</p>
          {Date.now() - extendedAt < 4000 && <p className="mt-2 text-sm font-medium text-live">Son saniye teklifi geldi: süre uzatıldı.</p>}
        </Card>

        <Card className="p-6">
          <p className="text-sm text-muted">Güncel fiyat <span className="text-xs">(KDV dahil)</span></p>
          <p key={flash} className="tnum bump font-display text-4xl font-bold text-brass" aria-live="polite">{formatTRY(snap.currentPrice)}</p>
          <p className="mt-1 text-sm text-muted">{snap.bidCount} teklif{snap.leaderTag ? ` · önde: ${snap.leaderTag}` : ''}</p>
          {me?.isLeader && live && <p className="mt-2 text-sm font-medium text-ok">En yüksek teklif sizde.</p>}
        </Card>

        {ended && isWinner && snap.status === 'ENDED_PENDING_PAYMENT' && (
          <Card className="border-ok p-6">
            <h2 className="text-lg font-semibold">Mezatı kazandınız!</h2>
            <p className="mt-1 text-sm text-muted">Süresi içinde ödemenizi tamamlayın; aksi halde mezat iptal edilir ve teklif yetkiniz kısıtlanabilir.</p>
            <LinkButton href={`/checkout?auction=${auctionId}`} size="lg" className="mt-4">Ödemeye geç</LinkButton>
          </Card>
        )}
        {ended && !isWinner && snap.status === 'UNSOLD' && <p className="text-sm text-muted">Bu mezat satışla sonuçlanmadı.</p>}

        <Card className="p-4">
          <h2 className="mb-3 font-medium">Teklif geçmişi</h2>
          {bids.length === 0 ? <p className="text-sm text-muted">Henüz teklif yok. İlk teklifi siz verin.</p> : (
            <ol className="divide-y divide-line/60 text-sm" aria-live="polite">
              {bids.map((b) => (
                <li key={b.id} className="flex items-center justify-between py-2">
                  <span>{b.bidderTag}{b.type === 'PROXY' && <span className="ml-2 text-xs text-muted">otomatik</span>}</span>
                  <span className="tnum font-medium">{formatTRY(b.amount)}</span>
                </li>
              ))}
            </ol>
          )}
        </Card>
      </section>

      <aside aria-label="Teklif ver" className="space-y-4 lg:sticky lg:top-24 lg:self-start">
        <Card className="p-4">
          <h2 className="mb-1 font-medium">Teklif ver</h2>
          <p className="mb-4 text-xs text-muted">Satıcı: {sellerName} · Minimum artış {formatTRY(minIncrement)}</p>
          {!loggedIn ? <LinkButton href={`/login?next=/auctions/${auctionId}`} size="lg" className="w-full">Teklif için giriş yap</LinkButton>
            : verifyNeeded ? <LinkButton href="/verify" variant="outline" size="lg" className="w-full">Önce hesabınızı doğrulayın</LinkButton>
            : !canBid ? <p className="text-sm text-muted">Bu mezata teklif veremezsiniz.</p> : (
              <div className="grid gap-3">
                <Field label="Teklifiniz (TL)">
                  <Input inputMode="decimal" value={amount} onChange={(e) => { touchedAmount.current = true; setAmount(e.target.value.replace(',', '.')); }} disabled={!live || left <= 0} />
                </Field>
                <div className="grid grid-cols-3 gap-2">
                  {quick.map((q) => <Button key={q} type="button" variant="outline" size="sm" disabled={!live} onClick={() => { touchedAmount.current = true; setAmount(q); }}>{formatTRY(q)}</Button>)}
                </div>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={useProxy} onChange={(e) => setUseProxy(e.target.checked)} /> Otomatik maksimum teklif</label>
                {useProxy && (
                  <Field label="Maksimum tutarınız (TL)" hint="Sistem sizin adınıza gerektiği kadar artırır, bu tutarı aşmaz. Tutar diğer katılımcılara gösterilmez.">
                    <Input inputMode="decimal" value={maxAmount} onChange={(e) => setMaxAmount(e.target.value.replace(',', '.'))} />
                  </Field>
                )}
                <Button size="lg" variant="live" disabled={!live || left <= 0 || busy || conn !== 'live'} onClick={() => place()}>{busy ? 'Gönderiliyor…' : 'Teklif ver'}</Button>
                {me?.proxyMax && <p className="text-xs text-muted">Aktif maksimum teklifiniz: {formatTRY(me.proxyMax)}</p>}
              </div>
            )}
          {msg && <p role="status" className={cn('mt-3 rounded px-3 py-2 text-sm', msg.ok ? 'bg-ok/10 text-ok' : 'bg-live/10 text-live')}>{msg.text}</p>}
        </Card>
        <p className="text-xs text-muted">Teklif verdiğinizde kazanırsanız ödeme yükümlülüğü doğar. <Link href="/legal/mezat-kurallari" className="underline">Mezat kuralları</Link></p>
      </aside>
    </div>
  );
}
