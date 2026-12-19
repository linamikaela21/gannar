import { swaggerUiHtml } from '@/server/openapi';

export const dynamic = 'force-static';

/** Swagger UI for /api/openapi.json. */
export function GET(): Response {
  return new Response(swaggerUiHtml('/api/openapi.json'), {
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}
