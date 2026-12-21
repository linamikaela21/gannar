import type { MetadataRoute } from 'next';

/** Public origin of the site: APP_BASE_URL, else Vercel's production domain, else localhost. */
export function siteUrl(env: Record<string, string | undefined>): string {
  if (env.APP_BASE_URL) return env.APP_BASE_URL.replace(/\/+$/, '');
  if (env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${env.VERCEL_PROJECT_PRODUCTION_URL}`;
  return 'http://localhost:3000';
}

/**
 * Only the player front is public content. The back office, the APIs, the login and the API
 * docs stay out of search results (they also send `noindex`).
 */
export function robotsFor(base: string): MetadataRoute.Robots {
  return {
    rules: { userAgent: '*', allow: '/', disallow: ['/backoffice', '/api/', '/auth/', '/docs'] },
    sitemap: `${base}/sitemap.xml`,
    host: base,
  };
}

export function sitemapFor(base: string): MetadataRoute.Sitemap {
  return [{ url: `${base}/`, changeFrequency: 'always', priority: 1 }];
}
