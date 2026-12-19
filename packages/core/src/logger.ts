export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogFields = Record<string, unknown>;

const RESERVED = new Set(['time', 'level', 'service', 'msg']);
const RANK: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface Logger {
  debug: (msg: string, fields?: LogFields) => void;
  info: (msg: string, fields?: LogFields) => void;
  warn: (msg: string, fields?: LogFields) => void;
  error: (msg: string, fields?: LogFields) => void;
  /** A logger whose lines always include `bound` (e.g. worker owner, request id). */
  child: (bound: LogFields) => Logger;
}

export interface LoggerOptions {
  sink?: (line: string) => void;
  now?: () => Date;
  minLevel?: LogLevel;
}

function replacer(_key: string, value: unknown): unknown {
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Error) return { name: value.name, message: value.message };
  return value;
}

function envLevel(): LogLevel {
  const v = typeof process === 'undefined' ? undefined : process.env.LOG_LEVEL;
  return v === 'debug' || v === 'info' || v === 'warn' || v === 'error' ? v : 'info';
}

/**
 * Structured logger: one JSON line per event on stdout (Vercel, Docker and k6 runs all collect
 * stdout). `time`, `level`, `service` and `msg` are reserved and cannot be overridden by fields.
 */
export function createLogger(
  service: string,
  opts: LoggerOptions = {},
  bound: LogFields = {},
): Logger {
  const sink =
    opts.sink ??
    ((line: string) => {
      console.log(line);
    });
  const now = opts.now ?? (() => new Date());
  const min = RANK[opts.minLevel ?? envLevel()];
  const write =
    (level: LogLevel) =>
    (msg: string, fields: LogFields = {}) => {
      if (RANK[level] < min) return;
      const rest = Object.fromEntries(
        Object.entries({ ...bound, ...fields }).filter(([k]) => !RESERVED.has(k)),
      );
      sink(JSON.stringify({ time: now().toISOString(), level, service, msg, ...rest }, replacer));
    };
  return {
    debug: write('debug'),
    info: write('info'),
    warn: write('warn'),
    error: write('error'),
    child: (more) => createLogger(service, opts, { ...bound, ...more }),
  };
}

/** Adapter for call sites that log `{ level, msg, ...fields }` objects (worker loop, handlers). */
export function eventLog(logger: Logger): (event: LogFields) => void {
  return ({ level, msg, ...fields }) => {
    const l: LogLevel = level === 'debug' || level === 'warn' || level === 'error' ? level : 'info';
    logger[l](typeof msg === 'string' ? msg : 'event', fields);
  };
}
