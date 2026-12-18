import { existsSync } from 'node:fs';
import type { NextConfig } from 'next';

// Monorepo: Next only reads .env from apps/web; load the root one too (local dev only —
// in production the platform injects the variables and no file exists).
const rootEnv = new URL('../../.env', import.meta.url);
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const nextConfig: NextConfig = {
  transpilePackages: ['@gannar/core', '@gannar/db'],
  serverExternalPackages: ['pg'],
  poweredByHeader: false,
};

export default nextConfig;
