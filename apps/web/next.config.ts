import { existsSync } from 'node:fs';
import type { NextConfig } from 'next';

// Monorepo: Next only reads .env from apps/web; load the root one too (local dev only —
// in production the platform injects the variables and no file exists).
// .env.local (secrets such as AUTH0_*) is loaded first so it wins over .env.
for (const file of ['../../.env.local', '../../.env']) {
  const url = new URL(file, import.meta.url);
  if (existsSync(url)) process.loadEnvFile(url);
}

const nextConfig: NextConfig = {
  transpilePackages: ['@gannar/core', '@gannar/db'],
  serverExternalPackages: ['pg'],
  poweredByHeader: false,
};

export default nextConfig;
