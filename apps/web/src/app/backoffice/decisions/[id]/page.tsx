import Link from 'next/link';
import { getDecision } from '@gannar/db';
import { Badge, Card, TableScroll } from '@/components/ui';
import { requireBackofficePage } from '@/server/backoffice-session';
import { getPool } from '@/server/runtime';
import { BackofficeNav, Forbidden } from '../../backoffice-nav';
import { SignalsCard } from '../../dashboard';
import {
  exposureRows,
  levelTone,
  limitLabel,
  reasonLabel,
  signalRows,
  timingRows,
} from '../../labels';

/** Reason in plain words, with the limit that failed when there is one. */
function reasonText(code: string, failed?: { limit: string; observed: string }): string {
  const label = reasonLabel(code);
  return failed ? `${label}: observado ${failed.observed}, límite ${failed.limit}` : label;
}

/** Why a bet was accepted or rejected: reason, score, signals, limits and rules in force. */
export default async function DecisionPage({
  params,
}: Readonly<{ params: Promise<{ id: string }> }>) {
  const { id } = await params;
  const { user, allowed } = await requireBackofficePage(
    `/backoffice/decisions/${encodeURIComponent(id)}`,
    'OPERATOR',
  );
  if (!allowed) return <Forbidden user={user} />;
  const n = Number(id);
  const d = Number.isSafeInteger(n) && n > 0 ? await getDecision(getPool(), n) : undefined;
  const exposure = d ? exposureRows(d.exposure, d.config) : [];
  const timing = timingRows(d?.timings ?? {});

  return (
    <>
      <BackofficeNav user={user} />
      <main className="g-page g-stack">
        <Link href="/backoffice">← Volver</Link>
        {!d ? (
          <h1>Decisión inexistente</h1>
        ) : (
          <>
            <h1>Decisión #{d.id}</h1>
            <Card title="Resumen">
              <dl className="g-dl">
                <dt>Resultado</dt>
                <dd>
                  <span data-testid="decision-outcome">
                    <Badge tone={d.outcome === 'ACCEPTED' ? 'success' : 'danger'}>
                      {d.outcome}
                    </Badge>
                  </span>
                </dd>
                <dt>Motivo</dt>
                <dd data-testid="decision-reason">
                  {d.reasonCode
                    ? reasonText(
                        d.reasonCode,
                        d.limits.find((l) => !l.passed),
                      )
                    : 'Aceptada: pasó todos los controles'}
                </dd>
                <dt>Nivel / score de la apuesta</dt>
                <dd>
                  <Badge tone={levelTone(d.level)}>{d.level ?? '—'}</Badge> {d.score ?? '—'} / 100
                </dd>
                <dt>Nivel del jugador</dt>
                <dd>
                  <Badge tone={levelTone(d.playerLevel)}>
                    <span data-testid="decision-player-level">{d.playerLevel ?? 'Sin dato'}</span>
                  </Badge>{' '}
                  <span className="g-small g-muted">
                    los topes usan el más estricto de los dos niveles
                  </span>
                </dd>
                <dt>Jugador</dt>
                <dd>
                  <Link href={`/backoffice/players/${encodeURIComponent(d.playerId)}`}>
                    {d.playerId}
                  </Link>
                </dd>
                <dt>Apuesta</dt>
                <dd>{d.reserveId}</dd>
                <dt>Versión de reglas</dt>
                <dd>v{d.configVersion}</dd>
                <dt>Latencia</dt>
                <dd>{d.latencyMs.toFixed(2)} ms</dd>
                <dt>Fecha</dt>
                <dd>{d.createdAt.toISOString()}</dd>
              </dl>
            </Card>

            <SignalsCard signals={signalRows(d.signals)} />

            <Card title="Límites evaluados">
              {d.limits.length === 0 ? (
                <p className="g-muted">
                  No se evaluaron límites (rechazo previo, por ejemplo por saldo).
                </p>
              ) : (
                <TableScroll label="Límites evaluados">
                  <table className="g-table">
                    <thead>
                      <tr>
                        <th scope="col">Control</th>
                        <th scope="col">Resultado</th>
                        <th scope="col">Límite</th>
                        <th scope="col">Observado</th>
                      </tr>
                    </thead>
                    <tbody>
                      {d.limits.map((l) => (
                        <tr key={l.code}>
                          <td>{limitLabel(l.code)}</td>
                          <td>
                            <Badge tone={l.passed ? 'success' : 'danger'}>
                              {l.passed ? 'OK' : 'Excedido'}
                            </Badge>
                          </td>
                          <td>{l.limit}</td>
                          <td>{l.observed}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableScroll>
              )}
            </Card>

            <Card title="Exposición (antes y después de esta apuesta)">
              {exposure.length === 0 ? (
                <p className="g-muted">Sin datos de exposición (rechazo antes de calcularla).</p>
              ) : (
                <TableScroll label="Exposición">
                  <table className="g-table">
                    <thead>
                      <tr>
                        <th scope="col">Alcance</th>
                        <th scope="col">Clave</th>
                        <th scope="col">Antes</th>
                        <th scope="col">Con esta apuesta</th>
                        <th scope="col">Tope</th>
                        <th scope="col">Uso</th>
                      </tr>
                    </thead>
                    <tbody>
                      {exposure.map((r) => (
                        <tr key={`${r.scope}-${r.key}`} data-testid="exposure-row">
                          <td>{r.scope}</td>
                          <td className="g-small">{r.key || '—'}</td>
                          <td>USD {r.before}</td>
                          <td>USD {r.after}</td>
                          <td>USD {r.limit}</td>
                          <td>
                            <span className="g-bar" aria-hidden="true">
                              <span style={{ width: `${String(Math.min(r.pct, 100))}%` }} />
                            </span>{' '}
                            {r.pct.toFixed(2)} %
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableScroll>
              )}
              <p className="g-small g-muted">
                El tope del jugador se muestra sin el factor de nivel; el que se aplicó está en
                &quot;Límites evaluados&quot;.
              </p>
            </Card>

            <Card title="Tiempo de respuesta por fase">
              <TableScroll label="Tiempo por fase">
                <table className="g-table">
                  <thead>
                    <tr>
                      <th scope="col">Fase</th>
                      <th scope="col">Tiempo</th>
                      <th scope="col">Parte del total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {timing.rows.map((r) => (
                      <tr key={r.phase} data-testid="timing-row">
                        <td>{r.label}</td>
                        <td>{r.ms.toFixed(2)} ms</td>
                        <td>
                          <span className="g-bar" aria-hidden="true">
                            <span style={{ width: `${String(r.pct)}%` }} />
                          </span>{' '}
                          {r.pct.toFixed(1)} %
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr data-testid="timing-total">
                      <th scope="row">Total dentro de la transacción</th>
                      <td>{timing.total.toFixed(2)} ms</td>
                      <td className="g-small g-muted">
                        latencia total de la petición: {d.latencyMs.toFixed(2)} ms
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </TableScroll>
            </Card>
          </>
        )}
      </main>
    </>
  );
}
