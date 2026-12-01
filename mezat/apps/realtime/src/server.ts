import { createServer } from 'node:http';
import { createAdapter } from '@socket.io/redis-adapter';
import { RateLimiterRedis } from 'rate-limiter-flexible';
import { Server, type Socket } from 'socket.io';
import { z } from 'zod';
import { getJoinState, placeBid } from './auction-engine';
import { verifyToken } from './auth';
import { broadcastBidResult, initBroadcaster, rooms } from './broadcast';
import { config } from './config';
import { BidError } from './errors';
import { type Ack, C2S } from './events';
import { prisma, redis } from './infra';
import { startScheduler } from './scheduler';

interface SocketData { userId?: string; role?: string; tokenExp?: number }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type EventsMap = { [event: string]: (...args: any[]) => void };
type S = Socket<EventsMap, EventsMap, EventsMap, SocketData>;

const joinSchema = z.object({ auctionId: z.string().min(1).max(40) });
const bidSchema = z.object({
  auctionId: z.string().min(1).max(40),
  amount: z.string().max(16),
  maxAmount: z.string().max(16).optional(),
  idempotencyKey: z.string().min(8).max(64),
  confirmHighAmount: z.boolean().optional(),
});

const bidLimiter = new RateLimiterRedis({ storeClient: redis, keyPrefix: 'rl:bid', points: 5, duration: 3 });
const joinLimiter = new RateLimiterRedis({ storeClient: redis, keyPrefix: 'rl:join', points: 20, duration: 10 });
const MAX_ROOMS_PER_SOCKET = 5;

const httpServer = createServer((req, res) => {
  if (req.url === '/healthz') {
    Promise.all([prisma.$queryRaw`SELECT 1`, redis.ping()])
      .then(() => { res.writeHead(200).end('ok'); })
      .catch(() => { res.writeHead(503).end('unhealthy'); });
    return;
  }
  res.writeHead(404).end();
});

const io = new Server(httpServer, {
  cors: { origin: config.ALLOWED_ORIGINS, credentials: true },
  maxHttpBufferSize: 10_000, // 10 KB
  pingInterval: 10_000,
  pingTimeout: 10_000,
  transports: ['websocket', 'polling'],
});
io.adapter(createAdapter(redis.duplicate(), redis.duplicate()));
initBroadcaster(io);

// Kimlik: token yoksa izleyici (salt okunur), geçersiz token varsa bağlantı reddedilir.
io.use(async (socket: S, next) => {
  const token = (socket.handshake.auth as { token?: string } | undefined)?.token;
  if (!token) return next();
  try {
    const c = await verifyToken(token);
    socket.data.userId = c.sub;
    socket.data.role = c.role;
    socket.data.tokenExp = c.exp;
    next();
  } catch {
    next(new Error('UNAUTHORIZED'));
  }
});

const clientIp = (s: S): string => {
  if (config.TRUST_PROXY) {
    const xff = s.handshake.headers['x-forwarded-for'];
    const first = (Array.isArray(xff) ? xff[0] : xff)?.split(',')[0]?.trim();
    if (first) return first;
  }
  return s.handshake.address;
};

function toAck(e: unknown): Ack {
  if (e instanceof BidError) return { ok: false, code: e.code, message: e.message, data: e.data };
  if (e instanceof z.ZodError) return { ok: false, code: 'INVALID_PAYLOAD', message: 'Geçersiz istek.' };
  if (e && typeof e === 'object' && 'msBeforeNext' in e) {
    return { ok: false, code: 'RATE_LIMITED', message: 'Çok hızlı teklif veriyorsunuz, birkaç saniye bekleyin.' };
  }
  const code = (e as { code?: string; meta?: { code?: string } })?.meta?.code ?? (e as { code?: string })?.code;
  if (code === '55P03') return { ok: false, code: 'BUSY', message: 'Mezat çok yoğun, tekrar deneyin.' };
  console.error('unhandled socket error', e);
  return { ok: false, code: 'INTERNAL', message: 'Beklenmeyen bir hata oluştu.' };
}

const reply = (ack: unknown, payload: Ack) => { if (typeof ack === 'function') (ack as (a: Ack) => void)(payload); };

io.on('connection', (socket: S) => {
  const { userId } = socket.data;
  if (userId) void socket.join(rooms.user(userId));

  socket.on(C2S.SYNC, (ack: unknown) => reply(ack, { ok: true, serverTime: new Date().toISOString() } as Ack));

  socket.on(C2S.LOBBY_JOIN, (ack: unknown) => { void socket.join(rooms.lobby); reply(ack, { ok: true }); });

  socket.on(C2S.JOIN, async (raw: unknown, ack: unknown) => {
    try {
      await joinLimiter.consume(userId ?? clientIp(socket));
      const { auctionId } = joinSchema.parse(raw);
      const auctionRooms = [...socket.rooms].filter((r) => r.startsWith('auction:'));
      if (auctionRooms.length >= MAX_ROOMS_PER_SOCKET && !socket.rooms.has(rooms.auction(auctionId))) {
        throw new BidError('RATE_LIMITED', 'Aynı anda çok fazla mezat takip ediyorsunuz.');
      }
      const state = await getJoinState(auctionId, userId);
      await socket.join(rooms.auction(auctionId));
      reply(ack, { ok: true, ...state });
    } catch (e) { reply(ack, toAck(e)); }
  });

  socket.on(C2S.LEAVE, async (raw: unknown, ack: unknown) => {
    try {
      const { auctionId } = joinSchema.parse(raw);
      await socket.leave(rooms.auction(auctionId));
      reply(ack, { ok: true });
    } catch (e) { reply(ack, toAck(e)); }
  });

  socket.on(C2S.BID, async (raw: unknown, ack: unknown) => {
    try {
      if (!userId) throw new BidError('AUTH_REQUIRED', 'Teklif vermek için giriş yapmalısınız.');
      if ((socket.data.tokenExp ?? 0) * 1000 < Date.now()) {
        throw new BidError('AUTH_EXPIRED', 'Oturum süresi doldu, bağlantı yenilenmeli.');
      }
      await bidLimiter.consume(userId);
      const p = bidSchema.parse(raw);
      const result = await placeBid({
        ...p,
        userId,
        ip: clientIp(socket),
        userAgent: socket.handshake.headers['user-agent'],
      });
      broadcastBidResult(p.auctionId, result);
      reply(ack, {
        ok: true,
        kind: result.kind,
        youAreLeading: result.youAreLeading,
        snapshot: result.snapshot,
      });
    } catch (e) { reply(ack, toAck(e)); }
  });
});

const worker = await startScheduler();
httpServer.listen(config.PORT, () => console.log(`realtime listening on :${config.PORT}`));

async function shutdown() {
  console.log('shutting down...');
  await worker.close();
  await new Promise<void>((r) => io.close(() => r()));
  await prisma.$disconnect();
  redis.disconnect();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
