import { createDemoPlayer, listPlayers, playerJson, readJson } from '@/server/player-bff';
import { getPool, log } from '@/server/runtime';

export function GET(): Promise<Response> {
  return playerJson(() => listPlayers(getPool()), log);
}

export function POST(request: Request): Promise<Response> {
  return playerJson(async () => {
    const body = await readJson<{ displayName?: unknown }>(request);
    const name = typeof body.displayName === 'string' ? body.displayName.slice(0, 60) : undefined;
    return createDemoPlayer(getPool(), name);
  }, log);
}
