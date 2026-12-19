import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildOpenApiSpec, swaggerUiHtml } from './openapi';

const API_DIR = fileURLToPath(new URL('../app/api', import.meta.url));
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

/** Every `app/api/** /route.ts` as an OpenAPI path (`[id]` → `{id}`) with its exported methods. */
function apiRoutes(): Map<string, string[]> {
  const files = readdirSync(API_DIR, { recursive: true, encoding: 'utf8' }).filter(
    (f) => f.endsWith(`${sep}route.ts`) || f === 'route.ts',
  );
  const routes = new Map<string, string[]>();
  for (const file of files) {
    const dir = relative(API_DIR, join(API_DIR, file, '..'))
      .split(sep)
      .join('/');
    const path = `/api/${dir}`.replace(/\[([^\]]+)\]/g, '{$1}');
    const source = readFileSync(join(API_DIR, file), 'utf8');
    const methods = METHODS.filter((m) =>
      new RegExp(`export\\s+(?:async\\s+)?(?:function|const)\\s+${m}\\b`).test(source),
    );
    routes.set(path, methods);
  }
  return routes;
}

describe('buildOpenApiSpec', () => {
  const spec = buildOpenApiSpec();

  it('is an OpenAPI 3.1 document', () => {
    expect(spec.openapi).toBe('3.1.0');
    expect(spec.info.title).toBeTruthy();
  });

  it('documents every API route and method, and nothing that does not exist', () => {
    const routes = apiRoutes();
    const documented = new Map(
      Object.entries(spec.paths).map(([path, item]) => [
        path,
        METHODS.filter((m) => m.toLowerCase() in item),
      ]),
    );
    expect(Object.fromEntries(documented)).toEqual(Object.fromEntries(routes));
  });

  it('derives provider request bodies from the zod schemas (strict, with limits)', () => {
    const reserve = spec.paths['/api/provider/reserve']?.post;
    const body = reserve?.requestBody?.content['application/json']?.schema;
    expect(body).toEqual({ $ref: '#/components/schemas/ReserveRequest' });
    const schema = spec.components.schemas.ReserveRequest as {
      additionalProperties?: boolean;
      required?: string[];
      properties?: Record<string, { minItems?: number; maxItems?: number }>;
    };
    expect(schema.additionalProperties).toBe(false);
    expect(schema.required).toEqual(
      expect.arrayContaining(['reserveId', 'playerId', 'stake', 'selections']),
    );
    expect(schema.properties?.selections).toMatchObject({ minItems: 1, maxItems: 20 });
  });

  it('adds the money and odds formats that zod refinements cannot express', () => {
    const props = (name: string) =>
      (spec.components.schemas[name] as { properties: Record<string, { pattern?: string }> })
        .properties;
    expect(props('ReserveRequest').stake?.pattern).toBe('^\\d+(\\.\\d{1,2})?$');
    expect(props('SettleRequest').payout?.pattern).toBe('^\\d+(\\.\\d{1,2})?$');
    expect(JSON.stringify(props('Selection').odds)).toMatch(/cuota/i);
    expect(props('ReserveRequest').reserveId?.pattern).toBe('^[A-Za-z0-9._:-]+$');
  });

  it('gives every operation a unique operationId and explicit security ([] when public)', () => {
    const ops = Object.values(spec.paths).flatMap((item) => Object.values(item));
    const ids = ops.map((op) => op.operationId);
    expect(ids.every((id) => typeof id === 'string' && id.length > 0)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ops.every((op) => Array.isArray(op.security))).toBe(true);
    expect(spec.paths['/api/player/bets/{reserveId}/finish']?.post).toMatchObject({
      operationId: 'postPlayerBetsFinish',
      security: [],
    });
  });

  it('declares the API key security scheme on provider operations', () => {
    expect(spec.components.securitySchemes).toHaveProperty('apiKey');
    expect(spec.paths['/api/provider/settle']?.post?.security).toEqual([
      { apiKey: [] },
      { bearerApiKey: [] },
    ]);
  });
});

describe('swaggerUiHtml', () => {
  it('loads Swagger UI pointed at the given spec URL', () => {
    const html = swaggerUiHtml('/api/openapi.json');
    expect(html).toMatch(/^<!DOCTYPE html>/);
    expect(html).toContain('swagger-ui-bundle.js');
    expect(html).toContain('"/api/openapi.json"');
  });
});
