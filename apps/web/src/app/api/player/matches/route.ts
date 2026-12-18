import { generateMatches } from '@gannar/core';

/** Matches and odds for a seed (the front picks a new seed on each load). */
export function GET(request: Request): Response {
  const raw = Number(new URL(request.url).searchParams.get('seed'));
  const seed = Number.isSafeInteger(raw) && raw > 0 ? raw : Math.floor(Math.random() * 1e9) + 1;
  return Response.json({ seed, matches: generateMatches(seed) });
}
