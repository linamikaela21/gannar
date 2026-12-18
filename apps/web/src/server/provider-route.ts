import { after } from 'next/server';
import { handleProvider, type ProviderOperation } from './provider-handler';
import { getPool, log } from './runtime';

/** Builds the POST handler of a provider route (app/api/provider/<op>/route.ts). */
export function providerRoute(op: ProviderOperation): (request: Request) => Promise<Response> {
  return (request) =>
    handleProvider(op, request, {
      pool: getPool(),
      apiKeySha256: process.env.PROVIDER_API_KEY_SHA256,
      // `after` is best-effort (same process, not retried): fine here because results are
      // already persisted and the worker processes anything left behind.
      defer: (task) => {
        after(async () => {
          try {
            await task();
          } catch (err) {
            log({
              level: 'warn',
              msg: 'deferred processing failed; worker will retry',
              op,
              error: String(err),
            });
          }
        });
      },
      log,
    });
}
