import Link from 'next/link';
import { getDecision } from '@gannar/db';
import { Badge, Card } from '@/components/ui';
import { requireBackofficePage } from '@/server/backoffice-session';
import { getPool } from '@/server/runtime';
import { BackofficeNav, Forbidden } from '../../backoffice-nav';
import { SignalsCard } from '../../dashboard';
import { levelTone, limitLabel, reasonLabel, signalRows } from '../../labels';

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
                <dt>Nivel / score</dt>
                <dd>
                  <Badge tone={levelTone(d.level)}>{d.level ?? '—'}</Badge> {d.score ?? '—'} / 100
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
              )}
            </Card>

            <Card title="Exposición y tiempos">
              <pre className="g-pre">
                {JSON.stringify({ exposure: d.exposure, timingsMs: d.timings }, null, 2)}
              </pre>
            </Card>
          </>
        )}
      </main>
    </>
  );
}
