import Link from 'next/link';
import { getBackofficePlayer, listPlayerLevelChanges, loadCurrentConfig } from '@gannar/db';
import { Badge, Card, TableScroll } from '@/components/ui';
import { hasRole } from '@/server/backoffice-roles';
import { requireBackofficePage } from '@/server/backoffice-session';
import { getPool } from '@/server/runtime';
import { BackofficeNav, Forbidden } from '../../backoffice-nav';
import { DecisionsTable, SignalsCard } from '../../dashboard';
import { levelTone, signalRows } from '../../labels';
import { LevelOverrideForm } from './level-form';

const hours = (sec: number) =>
  sec % 3600 === 0 ? `${String(sec / 3600)} h` : `${String(Math.round(sec / 60))} min`;

export default async function PlayerPage({
  params,
}: Readonly<{ params: Promise<{ playerId: string }> }>) {
  const { playerId } = await params;
  const path = `/backoffice/players/${encodeURIComponent(playerId)}`;
  const { user, allowed } = await requireBackofficePage(path, 'OPERATOR');
  if (!allowed) return <Forbidden user={user} />;
  const pool = getPool();
  const [player, changes, { config }] = await Promise.all([
    getBackofficePlayer(pool, playerId),
    listPlayerLevelChanges(pool, playerId),
    loadCurrentConfig(pool),
  ]);
  const isAdmin = hasRole(user.roles, 'ADMIN');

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
                <span className="g-muted">Nivel del jugador</span>
                <strong>
                  <Badge tone={levelTone(player.level)}>
                    <span data-testid="player-level">{player.level ?? 'LOW'}</span>
                  </Badge>
                </strong>
                <span className="g-small g-muted" data-testid="player-level-source">
                  {player.levelOverride ? 'Fijado a mano' : 'Automático'}
                </span>
              </div>
              <div className="g-card g-metric">
                <span className="g-muted">Última solicitud</span>
                <strong>
                  <Badge tone={levelTone(player.lastLevel)}>
                    {player.lastLevel ?? 'Sin datos'}
                  </Badge>{' '}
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
            <Card title="Cómo se calcula el nivel">
              <ul className="g-small">
                <li>
                  Cada solicitud tiene su nivel según el score (0–100) de sus señales. El nivel del
                  jugador <strong>sube apenas</strong> llega una solicitud más riesgosa y{' '}
                  <strong>baja un escalón</strong> recién después de{' '}
                  {hours(config.playerLevelDecaySec)} sin solicitudes de ese nivel.
                </li>
                <li>
                  Los topes de cada apuesta usan el nivel más estricto entre el de la apuesta y el
                  del jugador. Nivel automático hoy: <strong>{player.autoLevel ?? 'LOW'}</strong>
                  {player.levelOverride && (
                    <>
                      ; fijado a mano en <strong>{player.levelOverride}</strong>, que manda hasta
                      que un ADMIN lo vuelva a automático
                    </>
                  )}
                  .
                </li>
              </ul>
              {isAdmin && <LevelOverrideForm playerId={player.id} current={player.levelOverride} />}
            </Card>
            <Card title="Cambios manuales de nivel">
              {changes.length === 0 ? (
                <p className="g-muted">Nunca se fijó a mano.</p>
              ) : (
                <TableScroll label="Cambios manuales de nivel">
                  <table className="g-table">
                    <thead>
                      <tr>
                        <th scope="col">Fecha</th>
                        <th scope="col">Nivel</th>
                        <th scope="col">Motivo</th>
                        <th scope="col">Autor</th>
                      </tr>
                    </thead>
                    <tbody>
                      {changes.map((c) => (
                        <tr key={c.createdAt.toISOString()} data-testid="level-change-row">
                          <td className="g-small">{c.createdAt.toLocaleString('es')}</td>
                          <td>{c.level ?? 'Automático'}</td>
                          <td>{c.reason}</td>
                          <td className="g-small">{c.changedBy}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableScroll>
              )}
            </Card>
            <SignalsCard signals={signalRows(player.signals)} title="Señales (última solicitud)" />
            <DecisionsTable playerId={player.id} />
          </>
        )}
      </main>
    </>
  );
}
