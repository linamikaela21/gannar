import type { MetadataRoute } from 'next';
import { robotsFor, siteUrl } from './site';

export default function robots(): MetadataRoute.Robots {
  return robotsFor(siteUrl(process.env));
}
