// Generates a provider API key. Give the KEY to the provider (once, through a secure channel);
// store only its SHA-256 as PROVIDER_API_KEY_SHA256. The key itself is never persisted.
import { createHash, randomBytes } from 'node:crypto';

const key = process.argv[2] ?? `gk_${randomBytes(24).toString('base64url')}`;
const hash = createHash('sha256').update(key).digest('hex');
console.log(`PROVIDER_API_KEY=${key}`);
console.log(`PROVIDER_API_KEY_SHA256=${hash}`);
