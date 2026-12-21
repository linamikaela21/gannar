import type { MetadataRoute } from 'next';
import { siteUrl, sitemapFor } from './site';

export default function sitemap(): MetadataRoute.Sitemap {
  return sitemapFor(siteUrl(process.env));
}
