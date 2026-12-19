import { describe, expect, it } from 'vitest';
import { createLogger, eventLog } from './logger';

function capture() {
  const lines: string[] = [];
  return {
    lines,
    sink: (line: string) => lines.push(line),
    parsed: () => lines.map((l) => JSON.parse(l) as Record<string, unknown>),
  };
}

describe('createLogger', () => {
  it('writes one JSON line per event with time, level, service and fields', () => {
    const c = capture();
    const log = createLogger('web', { sink: c.sink, now: () => new Date('2026-12-18T10:00:00Z') });
    log.info('provider request', { op: 'reserve', latencyMs: 3.2 });
    expect(c.lines).toHaveLength(1);
    expect(c.parsed()[0]).toEqual({
      time: '2026-12-18T10:00:00.000Z',
      level: 'info',
      service: 'web',
      msg: 'provider request',
      op: 'reserve',
      latencyMs: 3.2,
    });
  });

  it('child loggers carry their bound fields and cannot override level, service or msg', () => {
    const c = capture();
    const log = createLogger('worker', { sink: c.sink }).child({ owner: 'w-1' });
    log.warn('tick', { level: 'debug', service: 'x', msg: 'y', claimed: 2 });
    expect(c.parsed()[0]).toMatchObject({
      level: 'warn',
      service: 'worker',
      msg: 'tick',
      owner: 'w-1',
      claimed: 2,
    });
  });

  it('serializes errors and bigints instead of throwing or printing {}', () => {
    const c = capture();
    const log = createLogger('web', { sink: c.sink });
    log.error('failed', { error: new Error('boom'), amount: 1250n });
    const e = c.parsed()[0];
    expect(e).toMatchObject({ error: { name: 'Error', message: 'boom' }, amount: '1250' });
  });

  it('drops events below the minimum level', () => {
    const c = capture();
    const log = createLogger('web', { sink: c.sink, minLevel: 'warn' });
    log.debug('a');
    log.info('b');
    log.warn('c');
    expect(c.parsed().map((e) => e.msg)).toEqual(['c']);
  });
});

describe('eventLog', () => {
  it('adapts legacy { level, msg, ...fields } events to the logger', () => {
    const c = capture();
    const log = eventLog(createLogger('web', { sink: c.sink }));
    log({ level: 'error', msg: 'admin api failed', error: 'x' });
    log({ msg: 'no level' });
    expect(c.parsed()).toMatchObject([
      { level: 'error', msg: 'admin api failed', error: 'x' },
      { level: 'info', msg: 'no level' },
    ]);
  });
});
