import Link from 'next/link';
import { getBackofficePlayer } from '@gannar/db';
import { Badge } from '@/components/ui';
import { requireBackofficePage } from '@/server/backoffice-session';
import { getPool } from '@/server/runtime';
import { BackofficeNav, Forbidden } from '../../backoffice-nav';
import { DecisionsTable, SignalsCard } from '../../dashboard';
import { levelTone, signalRows } from '../../labels';

export default async function PlayerPage({
  params,
}: Readonly<{ params: Promise<{ playerId: string }> }>) {
  const { playerId } = await params;
  const path = `/backoffice/players/${encodeURIComponent(playerId)}`;
  const { user, allowed } = await requireBackofficePage(path, 'OPERATOR');
  if (!allowed) return <Forbidden user={user} />;
  const player = await getBackofficePlayer(getPool(), playerId);

  return (
    <>
      <BackofficeNav user={user} />
      <main className="g-page g-stack">
        <Link href="/backoffice">← Volver</Link>
        {!player ? (
          <h1>Jugador inexistente</h1>
        ) : (
          <>
            <h1>{player.displayName}</h1>
            <div className="g-metrics">
              <div className="g-card g-metric">
                <span className="g-muted">Nivel</span>
                <strong>
                  <Badge tone={levelTone(player.level)}>{player.level ?? 'Sin datos'}</Badge>{' '}
                  {player.score ?? ''}
                </strong>
              </div>
              <div className="g-card g-metric">
                <span className="g-muted">Solicitudes analizadas</span>
                <strong>{player.requestsAnalyzed}</strong>
              </div>
              <div className="g-card g-metric">
                <span className="g-muted">Aceptadas / rechazadas</span>
                <strong>
                  {player.accepted} / {player.rejected}
                </strong>
              </div>
              <div className="g-card g-metric">
                <span className="g-muted">Exposición abierta</span>
                <strong>USD {player.openLiability}</strong>
              </div>
              <div className="g-card g-metric">
                <span className="g-muted">Saldo</span>
                <strong>USD {player.available}</strong>
              </div>
            </div>
            <SignalsCard signals={signalRows(player.signals)} title="Señales (última solicitud)" />
            <DecisionsTable playerId={player.id} />
          </>
        )}
      </main>
    </>
  );
}
