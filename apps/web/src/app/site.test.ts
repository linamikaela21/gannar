import { describe, expect, it } from 'vitest';
import { robotsFor, siteUrl, sitemapFor } from './site';

describe('siteUrl', () => {
  it('uses APP_BASE_URL when set, without a trailing slash', () => {
    expect(siteUrl({ APP_BASE_URL: 'https://gannar.example/' })).toBe('https://gannar.example');
  });

  it("falls back to Vercel's production domain", () => {
    expect(siteUrl({ VERCEL_PROJECT_PRODUCTION_URL: 'gannar.vercel.app' })).toBe(
      'https://gannar.vercel.app',
    );
  });

  it('defaults to localhost for development', () => {
    expect(siteUrl({})).toBe('http://localhost:3000');
  });
});

describe('robotsFor', () => {
  it('lets crawlers in the player front only and points to the sitemap', () => {
    expect(robotsFor('https://gannar.vercel.app')).toEqual({
      rules: { userAgent: '*', allow: '/', disallow: ['/backoffice', '/api/', '/auth/', '/docs'] },
      sitemap: 'https://gannar.vercel.app/sitemap.xml',
      host: 'https://gannar.vercel.app',
    });
  });
});

describe('sitemapFor', () => {
  it('lists the public home page only', () => {
    const entries = sitemapFor('https://gannar.vercel.app');
    expect(entries.map((e) => e.url)).toEqual(['https://gannar.vercel.app/']);
  });
});
