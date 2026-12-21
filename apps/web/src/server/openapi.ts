import {
  cancelRequestSchema,
  debitRequestSchema,
  reserveRequestSchema,
  riskConfigSchema,
  selectionSchema,
  settleRequestSchema,
  SIM_PROFILES,
} from '@gannar/core';
import { z } from 'zod';

/**
 * OpenAPI 3.1 description of the HTTP API, served at /api/openapi.json and rendered by Swagger UI
 * at /docs. Provider request bodies come straight from the zod schemas the use cases validate
 * with, so the documented contract cannot drift from the real one; openapi.test.ts also fails if
 * a route under app/api is added or removed without updating this file.
 */

type Schema = Record<string, unknown>;

interface Operation {
  operationId?: string;
  tags: string[];
  summary: string;
  description?: string;
  security?: Record<string, string[]>[];
  parameters?: Schema[];
  requestBody?: {
    required?: boolean;
    content: Record<string, { schema: Schema; example?: unknown }>;
  };
  responses: Record<string, Schema>;
}

export interface OpenApiSpec {
  openapi: '3.1.0';
  info: { title: string; version: string; description: string };
  servers: { url: string; description: string }[];
  tags: { name: string; description: string }[];
  paths: Record<string, Partial<Record<'get' | 'post', Operation>>>;
  components: { schemas: Record<string, Schema>; securitySchemes: Record<string, Schema> };
}

/** Fields whose format zod checks with `refine`, which JSON Schema cannot express. */
const MONEY_FIELDS = new Set(['stake', 'potentialPayout', 'amount', 'payout']);

/**
 * JSON Schema (2020-12, the dialect of OpenAPI 3.1) of what a zod schema accepts as input, with
 * the money and odds formats added to the plain strings that their refinements leave behind.
 */
function fromZod(schema: z.ZodType): Schema {
  const json = z.toJSONSchema(schema, {
    io: 'input',
    override: ({ jsonSchema, path }) => {
      const field = path.at(-1);
      if (path.at(-2) !== 'properties' || typeof field !== 'string') return;
      if (MONEY_FIELDS.has(field)) Object.assign(jsonSchema, MONEY);
      if (field === 'odds') Object.assign(jsonSchema, ODDS);
    },
  }) as Schema;
  delete json.$schema;
  return json;
}

const ref = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });
const json = (schema: Schema, example?: unknown) => ({
  content: { 'application/json': { schema, ...(example === undefined ? {} : { example }) } },
});
const reply = (description: string, schema: Schema = ref('Error'), headers?: Schema): Schema => ({
  description,
  ...json(schema),
  ...(headers ? { headers } : {}),
});
const header = (description: string): Schema => ({ description, schema: { type: 'string' } });
const query = (name: string, description: string, schema: Schema = { type: 'string' }): Schema => ({
  name,
  in: 'query',
  required: false,
  description,
  schema,
});
const pathParam = (name: string, description: string, schema: Schema = { type: 'string' }) => ({
  name,
  in: 'path',
  required: true,
  description,
  schema,
});

const MONEY: Schema = {
  type: 'string',
  pattern: '^\\d+(\\.\\d{1,2})?$',
  description: 'Importe como string decimal, hasta 2 decimales',
  examples: ['10.50'],
};
const ODDS: Schema = {
  type: 'string',
  description: 'Cuota decimal mayor que 1 y menor que 1000',
  examples: ['1.85'],
};
const ANY_OBJECT: Schema = { type: 'object', additionalProperties: true };
const page = (item: Schema): Schema => ({
  type: 'object',
  required: ['items', 'nextCursor'],
  properties: {
    items: { type: 'array', items: item },
    nextCursor: {
      type: ['string', 'null'],
      description: 'Pasar como `cursor` para la página siguiente; `null` al final',
    },
  },
});

const PROVIDER_SECURITY = [{ apiKey: [] }, { bearerApiKey: [] }];
const PROVIDER_HEADERS = {
  'x-request-id': header('Id de la petición (se respeta el recibido o se genera uno)'),
  'server-timing': header('Latencia del servidor, `total;dur=<ms>`'),
  'idempotent-replayed': header('`true` si la respuesta sale del almacén de idempotencia'),
};
const PROVIDER_ERRORS = {
  '400': reply('JSON inválido (`INVALID_JSON`) o payload fuera del schema (`VALIDATION_ERROR`)', {
    anyOf: [ref('Error'), ref('ValidationError')],
  }),
  '401': reply('API key ausente o inválida (`UNAUTHORIZED`)'),
  '409': reply(
    '`reserveId` reutilizado con otro payload, o transición inválida (`INVALID_TRANSITION`)',
  ),
  '429': reply('Demasiadas peticiones en curso para el mismo jugador: reintentar'),
  '503': reply(
    'No disponible temporalmente; no se movió dinero. Reintentar según `retry-after`',
    ref('Error'),
    { 'retry-after': header('Segundos a esperar antes de reintentar') },
  ),
};

const PLAYER_ERRORS = {
  '404': reply('Jugador o apuesta inexistente, o de otra sesión'),
  '429': reply('Límite por IP superado', ref('Error'), {
    'Retry-After': header('Segundos a esperar'),
  }),
  '503': reply('`PLAYER_SESSION_SECRET` sin configurar o error inesperado'),
};

const ADMIN_ERRORS = {
  '401': reply('Sin sesión de Auth0'),
  '403': reply('Rol insuficiente'),
  '503': reply('Error inesperado (`TEMPORARILY_UNAVAILABLE`)'),
};
const ADMIN_SECURITY = [{ auth0Session: [] }];
const CURSOR = query('cursor', 'Cursor opaco devuelto como `nextCursor` por la página anterior');
const LIMIT = query('limit', 'Tamaño de página', { type: 'integer', minimum: 1 });

const DESCRIPTION = `
API de **gannar**: decide en tiempo real si acepta una apuesta (riesgo + límites) y mantiene los saldos consistentes.

Todas las respuestas son JSON. Los importes van como **string decimal** con hasta 2 decimales (\`"10.50"\`) y las cuotas como decimal mayor que 1 (\`"1.85"\`).

## Páginas (no son parte de la API)

| Ruta | Qué es | Acceso |
| --- | --- | --- |
| \`/\` | Front del jugador: partidos, cuotas, cupón, saldo y actividad | Público |
| \`/backoffice\` | Resumen: métricas, jugadores, decisiones | Auth0 · OPERATOR |
| \`/backoffice/players/{playerId}\` | Detalle del jugador: nivel, señales, exposición | Auth0 · OPERATOR |
| \`/backoffice/decisions/{id}\` | Explicación de una decisión de riesgo | Auth0 · OPERATOR |
| \`/backoffice/rules\` | Editor de reglas e historial de versiones con diff | Auth0 · OPERATOR |
| \`/backoffice/simulator\` | Simulador de actividad | Auth0 · OPERATOR |
| \`/backoffice/admin\` | Administración (API key del proveedor) | Auth0 · ADMIN |
| \`/auth/login\` · \`/auth/logout\` | Inicio y cierre de sesión | — |
| \`/docs\` | Esta documentación | Público |
`.trim();

const TAGS = [
  {
    name: 'Proveedor',
    description: `Autenticación: header \`x-api-key: <clave>\` o \`Authorization: Bearer <clave>\`.

Todas las operaciones son **idempotentes por \`reserveId\` + operación**: un reintento con el mismo payload devuelve la respuesta original (header \`idempotent-replayed: true\`); el mismo \`reserveId\` con otro payload → \`409\`. Cada respuesta trae \`x-request-id\` y \`server-timing\`.`,
  },
  {
    name: 'Jugador (BFF)',
    description: `Público, sin cuentas (jugadores de demo). Usa los mismos casos de uso que la API del proveedor.

- **Sesión:** al crear un jugador, la respuesta agrega su id a la cookie \`gannar_players\` (httpOnly, firmada con \`PLAYER_SESSION_SECRET\`, hasta 20 jugadores). Todas las rutas solo actúan sobre los jugadores de esa cookie; un jugador ajeno o inexistente → \`404\`.
- **Límites por IP:** 20 jugadores nuevos por hora y 60 apuestas por minuto (\`PLAYER_CREATE_LIMIT_PER_HOUR\`, \`PLAYER_BET_LIMIT_PER_MINUTE\`). Al superarlos → \`429\` con \`Retry-After\`. Con la API key del proveedor, crear jugadores no tiene límite (k6 y el simulador por CLI).
- Sin \`PLAYER_SESSION_SECRET\` la API responde \`503\`.
- El servidor no confía en el cliente para el precio ni el resultado: de cada selección solo usa \`eventId\` y \`market\` (la cuota y \`isLive\` salen de la oferta del servidor según la hora del servidor).
- **Partidos con horario:** empieza un partido nuevo por minuto; se ofrece 5 minutos antes con mercados previos (\`1X2:HOME\`…), dura 3 minutos en vivo con mercados en vivo (\`LIVE:1X2:HOME\`…, más margen y límites de riesgo más estrictos) y termina para todos a la vez. Al terminar, el worker sortea el resultado una sola vez y liquida todas las apuestas abiertas del partido por el mismo camino que un \`settle\` del proveedor.`,
  },
  {
    name: 'Back office',
    description:
      'Requiere sesión de Auth0 con rol (cookie del navegador: iniciar sesión en `/auth/login` antes de probar desde aquí). Sin sesión → `401`; con rol insuficiente → `403`.',
  },
  { name: 'Operación', description: 'Salud del servicio y trabajo en segundo plano.' },
];

const COMPONENT_SCHEMAS: Record<string, Schema> = {
  Error: {
    type: 'object',
    required: ['error'],
    properties: { error: { type: 'string' } },
    additionalProperties: true,
  },
  ValidationError: {
    type: 'object',
    required: ['error', 'issues'],
    properties: {
      error: { const: 'VALIDATION_ERROR' },
      issues: { type: 'array', items: ANY_OBJECT, description: 'Issues de zod' },
    },
  },
  Money: MONEY,
  Balance: {
    type: 'object',
    properties: { available: ref('Money'), reserved: ref('Money') },
  },
  Risk: {
    type: 'object',
    properties: {
      score: { type: 'number', minimum: 0, maximum: 100 },
      level: { enum: ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] },
      configVersion: { type: 'integer', description: 'Versión de reglas usada' },
    },
  },
  Selection: fromZod(selectionSchema),
  ReserveRequest: fromZod(reserveRequestSchema),
  DebitRequest: fromZod(debitRequestSchema),
  SettleRequest: fromZod(settleRequestSchema),
  CancelRequest: fromZod(cancelRequestSchema),
  ReserveResponse: {
    type: 'object',
    required: ['reserveId', 'status', 'decisionId'],
    properties: {
      reserveId: { type: 'string' },
      status: { enum: ['ACCEPTED', 'REJECTED'] },
      reasonCode: {
        type: 'string',
        description: 'Solo si `REJECTED`, p. ej. `INSUFFICIENT_FUNDS`, `MARKET_LIABILITY`',
      },
      reason: { type: 'string', description: 'Solo si `REJECTED`: límite y valor observado' },
      decisionId: { type: 'integer' },
      balance: ref('Balance'),
      risk: ref('Risk'),
    },
  },
  BalanceChange: {
    type: 'object',
    properties: {
      reserveId: { type: 'string' },
      status: { type: 'string', examples: ['DEBITED', 'CANCELLED'] },
      balance: ref('Balance'),
      note: { type: 'string' },
    },
  },
  SettleResponse: {
    type: 'object',
    properties: { reserveId: { type: 'string' }, status: { const: 'RECEIVED' } },
  },
  PlayerSummary: {
    type: 'object',
    required: ['id', 'displayName', 'available', 'reserved'],
    properties: {
      id: { type: 'string' },
      displayName: { type: 'string' },
      available: ref('Money'),
      reserved: ref('Money'),
    },
  },
  PlayerView: {
    allOf: [
      ref('PlayerSummary'),
      {
        type: 'object',
        properties: {
          currency: { type: 'string' },
          activity: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                reserveId: { type: 'string' },
                status: { type: 'string' },
                stake: ref('Money'),
                potentialPayout: ref('Money'),
                payout: { type: ['string', 'null'] },
                reasonCode: { type: ['string', 'null'] },
                reason: { type: ['string', 'null'] },
                selections: { type: 'array', items: ref('Selection') },
                createdAt: { type: 'string', format: 'date-time' },
              },
            },
          },
        },
      },
    ],
  },
  RiskConfig: fromZod(riskConfigSchema),
};

const provider = (
  summary: string,
  description: string,
  body: string,
  example: unknown,
  ok: Record<string, Schema>,
): Operation => ({
  tags: ['Proveedor'],
  summary,
  description,
  security: PROVIDER_SECURITY,
  requestBody: { required: true, ...json(ref(body), example) },
  responses: { ...ok, ...PROVIDER_ERRORS },
});

const PATHS: OpenApiSpec['paths'] = {
  '/api/provider/reserve': {
    post: provider(
      'Decide y reserva',
      'Decide si acepta la apuesta y, si la acepta, reserva el stake y la exposición. `selections`: de 1 a 20, sin repetir `eventId` + `market`.',
      'ReserveRequest',
      {
        reserveId: 'R-1001',
        playerId: 'P-1',
        currency: 'USD',
        stake: '10.00',
        potentialPayout: '18.50',
        selections: [{ eventId: 'E-1', market: '1X2:home', odds: '1.85', isLive: false }],
      },
      {
        '200': reply(
          '`ACCEPTED`, o `REJECTED` por riesgo con `reasonCode`',
          ref('ReserveResponse'),
          PROVIDER_HEADERS,
        ),
      },
    ),
  },
  '/api/provider/debit': {
    post: provider(
      'Cobra una reserva',
      'Cobra una reserva aceptada (`RESERVED → DEBITED`).',
      'DebitRequest',
      { reserveId: 'R-1001', playerId: 'P-1', amount: '10.00' },
      { '200': reply('Debitada', ref('BalanceChange'), PROVIDER_HEADERS) },
    ),
  },
  '/api/provider/settle': {
    post: provider(
      'Liquida la apuesta',
      'Se guarda antes de responder y se aplica en segundo plano; si llega antes del `debit`, espera. `result`: `WON` (exige `payout` > 0 y ≤ `potentialPayout`) o `LOST` (sin `payout`, o `"0"`).',
      'SettleRequest',
      { reserveId: 'R-1001', playerId: 'P-1', result: 'WON', payout: '18.50' },
      { '202': reply('Recibido y persistido', ref('SettleResponse'), PROVIDER_HEADERS) },
    ),
  },
  '/api/provider/cancel': {
    post: provider(
      'Anula la apuesta',
      'Libera la reserva o reembolsa si ya estaba cobrada. Un `cancel` que llega antes del `reserve` hace que ese `reserve` se rechace después.',
      'CancelRequest',
      { reserveId: 'R-1001', playerId: 'P-1', reason: 'event void' },
      { '200': reply('Anulada', ref('BalanceChange'), PROVIDER_HEADERS) },
    ),
  },

  '/api/player/players': {
    get: {
      tags: ['Jugador (BFF)'],
      summary: 'Jugadores de esta sesión',
      responses: {
        '200': reply('Más nuevos primero', { type: 'array', items: ref('PlayerSummary') }),
        '503': PLAYER_ERRORS['503'],
      },
    },
    post: {
      tags: ['Jugador (BFF)'],
      summary: 'Crea un jugador de demo',
      description: 'Lo agrega a la cookie de sesión. Saldo inicial 1000.00 USD.',
      requestBody: {
        ...json(
          { type: 'object', properties: { displayName: { type: 'string', maxLength: 60 } } },
          { displayName: 'Ana' },
        ),
      },
      responses: {
        '200': reply(
          'Creado',
          { type: 'object', properties: { id: { type: 'string' } } },
          { 'set-cookie': header('`gannar_players` actualizada') },
        ),
        '400': reply('JSON inválido'),
        '429': PLAYER_ERRORS['429'],
        '503': PLAYER_ERRORS['503'],
      },
    },
  },
  '/api/player/players/{playerId}': {
    get: {
      tags: ['Jugador (BFF)'],
      summary: 'Saldo y actividad del jugador',
      parameters: [pathParam('playerId', 'Jugador de esta sesión')],
      responses: { '200': reply('Jugador', ref('PlayerView')), ...PLAYER_ERRORS },
    },
  },
  '/api/player/matches': {
    get: {
      tags: ['Jugador (BFF)'],
      summary: 'Partidos con horario y su estado',
      description:
        'Por empezar, en vivo y terminados hace menos de 2 minutos (con su resultado). `markets` son los mercados abiertos ahora: previos antes del inicio, en vivo durante el partido, ninguno al terminar. El estado sale de la hora del servidor (`now`).',
      responses: {
        '200': reply('Partidos', {
          type: 'object',
          properties: {
            now: { type: 'string', format: 'date-time' },
            matches: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  eventId: { type: 'string' },
                  home: { type: 'string' },
                  away: { type: 'string' },
                  startsAt: { type: 'string', format: 'date-time' },
                  endsAt: { type: 'string', format: 'date-time' },
                  state: { enum: ['UPCOMING', 'LIVE', 'FINISHED'] },
                  isLive: { type: 'boolean' },
                  outcome: { enum: ['HOME', 'DRAW', 'AWAY', null] },
                  markets: { type: 'array', items: ANY_OBJECT },
                },
              },
            },
          },
        }),
      },
    },
  },
  '/api/player/bets': {
    post: {
      tags: ['Jugador (BFF)'],
      summary: 'Apuesta (reserve + debit)',
      description:
        'De cada selección solo se usan `eventId` y `market`. Un evento o mercado que no se ofreció → `400`; un mercado cerrado a esta hora (previo después del inicio, en vivo antes del inicio, cualquiera después del final) → `409`.',
      requestBody: {
        required: true,
        ...json(
          {
            type: 'object',
            required: ['playerId', 'stake', 'selections'],
            properties: {
              playerId: { type: 'string' },
              stake: ref('Money'),
              selections: {
                type: 'array',
                minItems: 1,
                items: {
                  type: 'object',
                  required: ['eventId', 'market'],
                  properties: { eventId: { type: 'string' }, market: { type: 'string' } },
                },
              },
            },
          },
          {
            playerId: 'demo-0123456789',
            stake: '10.00',
            selections: [{ eventId: 'm-29440861', market: '1X2:HOME' }],
          },
        ),
      },
      responses: {
        '200': reply('Aceptada o rechazada por riesgo', {
          type: 'object',
          properties: {
            reserveId: { type: 'string' },
            status: { enum: ['ACCEPTED', 'REJECTED'] },
            reasonCode: { type: 'string' },
            reason: { type: 'string' },
            available: ref('Money'),
          },
        }),
        '400': reply('JSON, monto o mercado inválido'),
        '409': reply('Mercado cerrado a esta hora o no se pudo debitar'),
        ...PLAYER_ERRORS,
      },
    },
  },
  '/api/admin/me': {
    get: {
      tags: ['Back office'],
      summary: 'Usuario y rol de la sesión',
      security: ADMIN_SECURITY,
      parameters: [
        query('require', 'Rol exigido (por defecto OPERATOR)', { enum: ['OPERATOR', 'ADMIN'] }),
      ],
      responses: {
        '200': reply('Usuario', {
          type: 'object',
          properties: {
            name: { type: 'string' },
            roles: { type: 'array', items: { type: 'string' } },
          },
        }),
        '401': ADMIN_ERRORS['401'],
        '403': ADMIN_ERRORS['403'],
      },
    },
  },
  '/api/admin/metrics': {
    get: {
      tags: ['Back office'],
      summary: 'Métricas agregadas',
      security: ADMIN_SECURITY,
      responses: { '200': reply('Métricas', ANY_OBJECT), ...ADMIN_ERRORS },
    },
  },
  '/api/admin/players': {
    get: {
      tags: ['Back office'],
      summary: 'Jugadores con nivel, señales, solicitudes analizadas y exposición',
      security: ADMIN_SECURITY,
      parameters: [CURSOR, LIMIT],
      responses: {
        '200': reply('Página de jugadores', page(ANY_OBJECT)),
        '400': reply('Cursor inválido (`INVALID_CURSOR`)'),
        ...ADMIN_ERRORS,
      },
    },
  },
  '/api/admin/players/{playerId}/level': {
    get: {
      tags: ['Back office'],
      summary: 'Cambios manuales del nivel de un jugador (auditoría)',
      security: ADMIN_SECURITY,
      parameters: [pathParam('playerId', 'Id del jugador')],
      responses: { '200': reply('Cambios, el más reciente primero', ANY_OBJECT), ...ADMIN_ERRORS },
    },
    post: {
      tags: ['Back office'],
      summary: 'Fija el nivel de un jugador o lo vuelve a automático (solo ADMIN)',
      description:
        '`level: null` vuelve al nivel automático. El motivo es obligatorio y el cambio queda auditado con su autor.',
      security: ADMIN_SECURITY,
      parameters: [pathParam('playerId', 'Id del jugador')],
      requestBody: {
        required: true,
        ...json({
          type: 'object',
          required: ['level', 'reason'],
          properties: {
            level: { enum: ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL', null] },
            reason: { type: 'string' },
          },
        }),
      },
      responses: {
        '201': reply('Guardado', { type: 'object', properties: { ok: { const: true } } }),
        '400': reply('Nivel inválido o sin motivo (`INVALID_LEVEL`, `INVALID_LEVEL_CHANGE`)'),
        '404': reply('Jugador inexistente'),
        ...ADMIN_ERRORS,
      },
    },
  },
  '/api/admin/decisions': {
    get: {
      tags: ['Back office'],
      summary: 'Decisiones de riesgo',
      security: ADMIN_SECURITY,
      parameters: [
        CURSOR,
        LIMIT,
        query('playerId', 'Solo las de este jugador'),
        query('outcome', 'Solo las aceptadas o las rechazadas', { enum: ['ACCEPTED', 'REJECTED'] }),
      ],
      responses: {
        '200': reply('Página de decisiones', page(ANY_OBJECT)),
        '400': reply('Cursor inválido (`INVALID_CURSOR`)'),
        ...ADMIN_ERRORS,
      },
    },
  },
  '/api/admin/decisions/{id}': {
    get: {
      tags: ['Back office'],
      summary: 'Explicación completa de una decisión',
      security: ADMIN_SECURITY,
      parameters: [pathParam('id', 'Id de la decisión', { type: 'integer', minimum: 1 })],
      responses: {
        '200': reply('Decisión con señales, límites evaluados y versión de reglas', ANY_OBJECT),
        '404': reply('Inexistente (`NOT_FOUND`)'),
        ...ADMIN_ERRORS,
      },
    },
  },
  '/api/admin/rules': {
    get: {
      tags: ['Back office'],
      summary: 'Configuración de riesgo vigente',
      security: ADMIN_SECURITY,
      responses: {
        '200': reply('Versión y configuración', {
          type: 'object',
          properties: { version: { type: 'integer' }, config: ref('RiskConfig') },
        }),
        ...ADMIN_ERRORS,
      },
    },
    post: {
      tags: ['Back office'],
      summary: 'Publica una nueva versión de reglas (solo ADMIN)',
      description:
        'La siguiente apuesta ya usa la nueva versión. El autor es el usuario de la sesión (nombre y `sub` de Auth0). Un OPERATOR recibe `403`.',
      security: ADMIN_SECURITY,
      requestBody: {
        required: true,
        ...json({
          type: 'object',
          required: ['config', 'reason'],
          properties: { config: ref('RiskConfig'), reason: { type: 'string' } },
        }),
      },
      responses: {
        '201': reply('Publicada', {
          type: 'object',
          properties: { ok: { const: true }, version: { type: 'integer' } },
        }),
        '400': reply('Reglas inválidas (`INVALID_RULES`, con `errors`)'),
        ...ADMIN_ERRORS,
      },
    },
  },
  '/api/admin/rules/history': {
    get: {
      tags: ['Back office'],
      summary: 'Versiones anteriores con su diff',
      security: ADMIN_SECURITY,
      parameters: [
        query('cursor', 'Versión desde la que continuar (hacia atrás)', {
          type: 'integer',
          minimum: 1,
        }),
        LIMIT,
      ],
      responses: {
        '200': reply('Página de versiones, más nuevas primero', page(ANY_OBJECT)),
        '400': reply('Cursor inválido (`INVALID_CURSOR`)'),
        ...ADMIN_ERRORS,
      },
    },
  },
  '/api/admin/simulator/step': {
    post: {
      tags: ['Back office'],
      summary: 'Un paso del simulador de actividad',
      security: ADMIN_SECURITY,
      requestBody: {
        required: true,
        ...json(
          {
            type: 'object',
            required: ['profile', 'seed'],
            properties: {
              profile: { enum: [...SIM_PROFILES] },
              seed: { type: 'number' },
              playerId: { type: 'string' },
              settle: { type: 'boolean' },
            },
          },
          { profile: 'casual', seed: 42 },
        ),
      },
      responses: {
        '200': reply('Resultado del paso', ANY_OBJECT),
        '400': reply('Paso inválido (`INVALID_STEP`)'),
        ...ADMIN_ERRORS,
      },
    },
  },

  '/api/health': {
    get: {
      tags: ['Operación'],
      summary: 'Liveness, o readiness con `?deep=1`',
      parameters: [
        query('deep', 'Presente → revisa base de datos, cola de liquidaciones y reservas vencidas'),
      ],
      responses: {
        '200': reply('`ok` o `degraded`', {
          type: 'object',
          properties: {
            status: { enum: ['ok', 'degraded'] },
            check: { enum: ['liveness', 'readiness'] },
          },
          additionalProperties: true,
        }),
        '503': reply('`down` (solo con `deep`)', ANY_OBJECT),
      },
    },
  },
  '/api/internal/worker/tick': {
    get: {
      tags: ['Operación'],
      summary: 'Procesa liquidaciones pendientes y expira reservas',
      description: 'Lo llama el cron externo cada minuto. `POST` hace lo mismo.',
      security: [{ workerSecret: [] }],
      responses: {
        '200': reply('Totales procesados y duración', ANY_OBJECT),
        '401': reply('Secreto ausente o inválido'),
        '503': reply('Error a mitad del tick', ANY_OBJECT),
      },
    },
    post: {
      tags: ['Operación'],
      summary: 'Igual que GET',
      security: [{ workerSecret: [] }],
      responses: {
        '200': reply('Totales procesados y duración', ANY_OBJECT),
        '401': reply('Secreto ausente o inválido'),
        '503': reply('Error a mitad del tick', ANY_OBJECT),
      },
    },
  },
  '/api/openapi.json': {
    get: {
      tags: ['Operación'],
      summary: 'Este documento OpenAPI',
      responses: { '200': reply('OpenAPI 3.1', ANY_OBJECT) },
    },
  },
};

const pascal = (word: string): string =>
  word
    .split(/[^A-Za-z0-9]+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join('');

/**
 * `post` + `/api/player/bets` → `postPlayerBets`. A trailing path
 * parameter becomes `By<Name>` so it differs from the collection (`getAdminDecisionsById`).
 */
function operationId(method: string, path: string): string {
  const segments = path.split('/').filter((s) => s && s !== 'api');
  const words = segments.flatMap((s, i) => {
    const param = /^\{(.+)\}$/.exec(s)?.[1];
    if (!param) return [pascal(s)];
    return i === segments.length - 1 ? [`By${pascal(param)}`] : [];
  });
  return method + words.join('');
}

/** Fills each operation's operationId and makes public operations say so (`security: []`). */
function finishPaths(paths: OpenApiSpec['paths']): OpenApiSpec['paths'] {
  return Object.fromEntries(
    Object.entries(paths).map(([path, item]) => [
      path,
      Object.fromEntries(
        Object.entries(item).map(([method, op]) => [
          method,
          { operationId: operationId(method, path), security: [], ...op },
        ]),
      ),
    ]),
  );
}

export function buildOpenApiSpec(): OpenApiSpec {
  return {
    openapi: '3.1.0',
    info: { title: 'gannar API', version: '1.0.0', description: DESCRIPTION },
    servers: [
      { url: '/', description: 'Este servidor' },
      { url: 'https://gannar.vercel.app', description: 'Producción' },
    ],
    tags: TAGS,
    paths: finishPaths(PATHS),
    components: {
      schemas: COMPONENT_SCHEMAS,
      securitySchemes: {
        apiKey: {
          type: 'apiKey',
          in: 'header',
          name: 'x-api-key',
          description: 'API key del proveedor',
        },
        bearerApiKey: {
          type: 'http',
          scheme: 'bearer',
          description: 'La misma API key como Bearer',
        },
        auth0Session: {
          type: 'apiKey',
          in: 'cookie',
          name: '__session',
          description: 'Cookie de sesión de Auth0 (iniciar sesión en /auth/login)',
        },
        workerSecret: { type: 'http', scheme: 'bearer', description: '`WORKER_TICK_SECRET`' },
      },
    },
  };
}

/** Swagger UI version loaded from the CDN (pinned so the page does not change under us). */
const SWAGGER_UI = 'https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.36.0';

/** Standalone Swagger UI page for the spec at `specUrl`. */
export function swaggerUiHtml(specUrl: string): string {
  return `<!DOCTYPE html>
<html lang="es">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>gannar API · Swagger</title>
    <link rel="stylesheet" href="${SWAGGER_UI}/swagger-ui.css" />
  </head>
  <body>
    <div id="swagger-ui"></div>
    <script src="${SWAGGER_UI}/swagger-ui-bundle.js" crossorigin="anonymous"></script>
    <script>
      window.ui = SwaggerUIBundle({
        url: ${JSON.stringify(specUrl)},
        dom_id: '#swagger-ui',
        deepLinking: true,
        persistAuthorization: true,
        tryItOutEnabled: false,
      });
    </script>
  </body>
</html>
`;
}
