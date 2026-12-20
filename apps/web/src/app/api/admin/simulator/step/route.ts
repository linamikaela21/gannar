import { isSimProfile } from '@gannar/core';
import { adminJson } from '@/server/admin-route';
import { demoSchedule } from '@/server/player-handler';
import { getPool } from '@/server/runtime';
import { runSimulatorStep, SimulatorError } from '@/server/simulator';

/**
 * One simulator tick: `{ profile, seed, playerId? }`, on the matches open right now. The back office calls it once per
 * tick, so each request stays short (serverless limits) and the run can be stopped at any time.
 */
export function POST(request: Request): Promise<Response> {
  return adminJson('OPERATOR', async () => {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const profile = body?.profile;
    const seed = body?.seed;
    if (!isSimProfile(profile) || typeof seed !== 'number') {
      return Response.json({ error: 'INVALID_STEP' }, { status: 400 });
    }
    try {
      return await runSimulatorStep(getPool(), {
        profile,
        seed,
        now: new Date(),
        schedule: demoSchedule(process.env),
        ...(typeof body?.playerId === 'string' ? { playerId: body.playerId } : {}),
      });
    } catch (err) {
      if (!(err instanceof SimulatorError)) throw err;
      return Response.json({ error: err.message }, { status: 400 });
    }
  });
}
