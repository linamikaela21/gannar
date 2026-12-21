import { describe, expect, it } from 'vitest';
import { appliedLevel, effectivePlayerLevel, nextPlayerLevel } from './player-level';

const T0 = new Date('2026-12-20T12:00:00Z');
const later = (sec: number) => new Date(T0.getTime() + sec * 1000);
const DAY = 86_400;

describe('nextPlayerLevel — the player level only escalates on its own', () => {
  it('a new player takes the level of its first request', () => {
    expect(nextPlayerLevel({ level: null, since: null }, 'MEDIUM', T0, DAY)).toEqual({
      level: 'MEDIUM',
      since: T0,
    });
  });

  it('a riskier request raises the level and restarts the clock', () => {
    expect(nextPlayerLevel({ level: 'LOW', since: T0 }, 'HIGH', later(60), DAY)).toEqual({
      level: 'HIGH',
      since: later(60),
    });
  });

  it('a request at the same level keeps the level and restarts the clock', () => {
    expect(nextPlayerLevel({ level: 'HIGH', since: T0 }, 'HIGH', later(600), DAY)).toEqual({
      level: 'HIGH',
      since: later(600),
    });
  });

  it('a calmer request does not lower it before the decay period', () => {
    expect(nextPlayerLevel({ level: 'CRITICAL', since: T0 }, 'LOW', later(DAY - 1), DAY)).toEqual({
      level: 'CRITICAL',
      since: T0,
    });
  });

  it('after a full decay period without risk it drops one level, never below the request', () => {
    expect(nextPlayerLevel({ level: 'CRITICAL', since: T0 }, 'LOW', later(DAY), DAY)).toEqual({
      level: 'HIGH',
      since: later(DAY),
    });
    expect(nextPlayerLevel({ level: 'MEDIUM', since: T0 }, 'LOW', later(DAY), DAY)).toEqual({
      level: 'LOW',
      since: later(DAY),
    });
  });
});

describe('effectivePlayerLevel', () => {
  it('a manual override wins over the automatic level, in both directions', () => {
    expect(effectivePlayerLevel('LOW', 'CRITICAL')).toBe('CRITICAL');
    expect(effectivePlayerLevel('HIGH', 'LOW')).toBe('LOW');
  });

  it('without override it is the automatic level (LOW for a player never analysed)', () => {
    expect(effectivePlayerLevel('HIGH', null)).toBe('HIGH');
    expect(effectivePlayerLevel(null, null)).toBe('LOW');
  });
});

describe('appliedLevel — the stricter of the bet and the player', () => {
  it('a small bet from a HIGH player is treated as HIGH', () => {
    expect(appliedLevel('LOW', 'HIGH')).toBe('HIGH');
  });

  it('a CRITICAL bet from a LOW player is treated as CRITICAL', () => {
    expect(appliedLevel('CRITICAL', 'LOW')).toBe('CRITICAL');
  });
});
