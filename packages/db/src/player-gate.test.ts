import { describe, expect, it } from 'vitest';
import { PlayerBusyError, withPlayerGate } from './player-gate';

const tick = () => new Promise((r) => setTimeout(r, 5));

describe('withPlayerGate', () => {
  it('runs work for the same player one at a time, in arrival order', async () => {
    const log: string[] = [];
    const job = (name: string) => async () => {
      log.push(`${name}:start`);
      await tick();
      log.push(`${name}:end`);
      return name;
    };
    const results = await Promise.all([
      withPlayerGate('P', job('a')),
      withPlayerGate('P', job('b')),
      withPlayerGate('P', job('c')),
    ]);
    expect(results).toEqual(['a', 'b', 'c']);
    expect(log).toEqual(['a:start', 'a:end', 'b:start', 'b:end', 'c:start', 'c:end']);
  });

  it('runs different players in parallel', async () => {
    let running = 0;
    let peak = 0;
    const job = async () => {
      peak = Math.max(peak, ++running);
      await tick();
      running--;
    };
    await Promise.all(['A', 'B', 'C'].map((p) => withPlayerGate(p, job)));
    expect(peak).toBe(3);
  });

  it('a failure releases the gate and reaches only its own caller', async () => {
    const failing = withPlayerGate('P', () => Promise.reject(new Error('boom')));
    const next = withPlayerGate('P', () => Promise.resolve('ok'));
    await expect(failing).rejects.toThrow('boom');
    await expect(next).resolves.toBe('ok');
  });
});

describe('withPlayerGate backpressure', () => {
  it('rejects at once with PlayerBusyError when the player already has maxQueued requests', async () => {
    let release: () => void = () => {
      throw new Error('blocker not started');
    };
    const blocker = new Promise<void>((r) => {
      release = r;
    });
    const first = withPlayerGate('Q', () => blocker, { maxQueued: 2 });
    const second = withPlayerGate('Q', () => Promise.resolve('second'), { maxQueued: 2 });
    const third = withPlayerGate('Q', () => Promise.resolve('third'), { maxQueued: 2 });
    await expect(third).rejects.toBeInstanceOf(PlayerBusyError);
    release();
    await first;
    await expect(second).resolves.toBe('second');
    // Once the queue drains the player is accepted again.
    await expect(
      withPlayerGate('Q', () => Promise.resolve('later'), { maxQueued: 2 }),
    ).resolves.toBe('later');
  });

  it('without maxQueued never rejects (settlements must always be applied)', async () => {
    const all = Array.from({ length: 50 }, (_, i) => withPlayerGate('W', () => Promise.resolve(i)));
    expect(await Promise.all(all)).toHaveLength(50);
  });
});
