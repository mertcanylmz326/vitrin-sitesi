import { AuctionStatus } from '@prisma/client';
import { Queue, Worker, type Job } from 'bullmq';
import { closeAuction, defaultOverduePayments, startAuction } from './auction-lifecycle';
import { broadcastEnded, broadcastStarted } from './broadcast';
import { config } from './config';
import { bullConnection, prisma } from './infra';

const QUEUE = 'auction-lifecycle';
const HORIZON_MS = 30_000;

export const lifecycleQueue = new Queue(QUEUE, {
  connection: bullConnection,
  defaultJobOptions: {
    removeOnComplete: true,
    removeOnFail: 500,
    attempts: 3,
    backoff: { type: 'exponential', delay: 500 },
  },
});

/**
 * jobId, bitiş/başlangıç zamanını içerir -> aynı zaman için çift iş eklenmez (idempotent),
 * anti-sniping ile bitiş değiştiğinde yeni zamana yeni iş eklenir.
 */
const armStart = (id: string, startsAt: Date) =>
  lifecycleQueue.add('start', { auctionId: id }, {
    jobId: `start-${id}-${startsAt.getTime()}`,
    delay: Math.max(0, startsAt.getTime() - Date.now()),
  });

const armClose = (id: string, endsAt: Date) =>
  lifecycleQueue.add('close', { auctionId: id }, {
    jobId: `close-${id}-${endsAt.getTime()}`,
    delay: Math.max(0, endsAt.getTime() - Date.now()) + 15, // küçük tampon; asıl karar DB saatiyle verilir
  });

async function handleStart(auctionId: string) {
  const r = await startAuction(auctionId);
  if (r.kind === 'STARTED') {
    broadcastStarted(r.snapshot);
    await armClose(auctionId, r.endsAt);
  } else if (r.kind === 'TOO_EARLY') {
    await armStart(auctionId, r.startsAt);
  }
}

async function handleClose(auctionId: string) {
  const r = await closeAuction(auctionId);
  if (r.kind === 'TOO_EARLY') {
    // Anti-sniping ile uzamış: yeni bitişe yeniden kur.
    await armClose(auctionId, r.endsAt);
  } else if (r.kind === 'SOLD') {
    broadcastEnded(r.snapshot, { sold: true, winnerId: r.winnerId, paymentDueAt: r.paymentDueAt });
  } else if (r.kind === 'UNSOLD') {
    broadcastEnded(r.snapshot, { sold: false });
  }
}

/** Güvenlik ağı: Redis'te iş kaybolsa / servis kapalı kalsa bile her şey bir sonraki turda toparlanır. */
async function sweep() {
  const horizon = new Date(Date.now() + HORIZON_MS);
  const [toStart, toClose] = await Promise.all([
    prisma.auction.findMany({
      where: { status: AuctionStatus.SCHEDULED, startsAt: { lte: horizon } },
      select: { id: true, startsAt: true },
      take: 200,
    }),
    prisma.auction.findMany({
      where: { status: AuctionStatus.LIVE, endsAt: { lte: horizon } },
      select: { id: true, endsAt: true },
      take: 200,
    }),
  ]);
  await Promise.all([
    ...toStart.map((a) => armStart(a.id, a.startsAt)),
    ...toClose.map((a) => armClose(a.id, a.endsAt)),
  ]);
  await defaultOverduePayments();
}

export async function startScheduler(): Promise<Worker> {
  await lifecycleQueue.upsertJobScheduler('sweeper', { every: config.SWEEP_INTERVAL_MS }, { name: 'sweep', data: {} });

  const worker = new Worker(
    QUEUE,
    async (job: Job) => {
      switch (job.name) {
        case 'start': return handleStart(job.data.auctionId);
        case 'close': return handleClose(job.data.auctionId);
        case 'sweep': return sweep();
      }
    },
    { connection: bullConnection, concurrency: 20 },
  );
  worker.on('failed', (job, err) => console.error(`job ${job?.name}:${job?.id} failed`, err));
  return worker;
}
