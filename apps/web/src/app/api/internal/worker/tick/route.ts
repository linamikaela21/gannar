import { handleWorkerTick } from '@/server/worker-tick-handler';
import { getPool, log } from '@/server/runtime';

export const dynamic = 'force-dynamic';
// Vercel Hobby allows up to 60 s; the handler stops starting ticks after its budget.
export const maxDuration = 30;

const handler = (request: Request): Promise<Response> =>
  handleWorkerTick(request, {
    pool: getPool(),
    secret: process.env.WORKER_TICK_SECRET,
    log,
    budgetMs: 20_000,
  });

export const GET = handler;
export const POST = handler;
