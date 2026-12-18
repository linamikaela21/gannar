import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  transpilePackages: ['@gannar/core'],
  poweredByHeader: false,
};

export default nextConfig;
