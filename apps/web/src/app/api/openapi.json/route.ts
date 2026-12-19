import { buildOpenApiSpec } from '@/server/openapi';

export const dynamic = 'force-static';

/** The OpenAPI 3.1 document rendered by Swagger UI at /docs. */
export function GET(): Response {
  return Response.json(buildOpenApiSpec());
}
