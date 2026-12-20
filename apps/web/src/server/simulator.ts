import {
  type DemoSchedule,
  formatMoney,
  isSimProfile,
  planBets,
  type SimProfile,
} from '@gannar/core';
import { getBalance } from '@gannar/db';
import type pg from 'pg';
import { createDemoPlayer, listMatches, placeBet, PlayerError } from './player-bff';

/**
 * One tick of the activity simulator. The browser drives the ticks (one short request each,
 * within serverless limits); every bet goes through the player BFF, so through the same
 * reserve → debit use cases, risk engine and ledger as real traffic. It bets on the matches
 * open at `now`; its bets settle when those matches end, like every other demo bet.
 */

export class SimulatorError extends Error {}

export interface SimulatorStepInput {
  profile: SimProfile;
  /** Seed of this tick's bets. */
  seed: number;
  /** Player of the previous ticks; a new one is created when missing. */
  playerId?: string;
  now: Date;
  schedule: DemoSchedule;
}

export interface SimulatorStep {
  playerId: string;
  placed: number;
  accepted: number;
  rejected: number;
  /** Rejections by reason code. */
  reasons: Record<string, number>;
  available: string;
}

export async function runSimulatorStep(
  pool: pg.Pool,
  input: SimulatorStepInput,
): Promise<SimulatorStep> {
  if (!isSimProfile(input.profile)) throw new SimulatorError('Perfil desconocido');
  if (!Number.isSafeInteger(input.seed)) throw new SimulatorError('Semilla inválida');

  let playerId = input.playerId;
  if (playerId === undefined) {
    playerId = (await createDemoPlayer(pool, `Simulador · ${input.profile}`)).id;
  } else {
    const found = await pool.query('SELECT 1 FROM players WHERE id = $1', [playerId]);
    if (found.rowCount === 0) throw new SimulatorError('Jugador inexistente');
  }

  const step: SimulatorStep = {
    playerId,
    placed: 0,
    accepted: 0,
    rejected: 0,
    reasons: {},
    available: '0.00',
  };
  const { matches } = await listMatches(pool, input.now, input.schedule);
  const open = matches.filter((m) => m.markets.length > 0);
  if (open.length === 0) throw new SimulatorError('No hay partidos abiertos');
  for (const bet of planBets(input.profile, open, input.seed)) {
    try {
      const r = await placeBet(pool, { playerId, ...bet }, input.now);
      step.placed++;
      if (r.status === 'ACCEPTED') {
        step.accepted++;
      } else {
        step.rejected++;
        const code = r.reasonCode ?? 'OTHER';
        step.reasons[code] = (step.reasons[code] ?? 0) + 1;
      }
    } catch (err) {
      if (!(err instanceof PlayerError)) throw err;
      throw new SimulatorError(err.message);
    }
  }

  step.available = formatMoney((await getBalance(pool, playerId)).available);
  return step;
}
