import Link from 'next/link';
import { listLevelOverrides } from '@gannar/db';
import { Badge, Card, TableScroll } from '@/components/ui';
import { requireBackofficePage } from '@/server/backoffice-session';
import { getPool } from '@/server/runtime';
import { BackofficeNav, Forbidden } from '../backoffice-nav';
import { levelTone } from '../labels';

export default async function AdminPage() {
  const { user, allowed } = await requireBackofficePage('/backoffice/admin', 'ADMIN');
  if (!allowed) return <Forbidden user={user} />;
  const overrides = await listLevelOverrides(getPool());
  return (
    <>
      <BackofficeNav user={user} />
      <main className="g-page g-stack">
        <h1>Administración</h1>
        <Card title="Qué puede hacer un ADMIN">
          <ul className="g-small">
            <li>
              Publicar una nueva versión de las reglas de riesgo (un OPERATOR solo las ve):{' '}
              <Link href="/backoffice/rules">Editar reglas de riesgo</Link>.
            </li>
            <li>
              Fijar a mano el nivel de un jugador, o volverlo a automático, desde su ficha. Cada
              cambio queda auditado con motivo, autor y fecha.
            </li>
          </ul>
        </Card>
        <Card title="Niveles fijados a mano">
          {overrides.length === 0 ? (
            <p className="g-muted">Ningún jugador tiene el nivel fijado a mano.</p>
          ) : (
            <TableScroll label="Niveles fijados a mano">
              <table className="g-table">
                <thead>
                  <tr>
                    <th scope="col">Jugador</th>
                    <th scope="col">Nivel fijo</th>
                    <th scope="col">Automático</th>
                    <th scope="col">Motivo</th>
                    <th scope="col">Autor</th>
                    <th scope="col">Fecha</th>
                  </tr>
                </thead>
                <tbody>
                  {overrides.map((o) => (
                    <tr key={o.playerId} data-testid="override-row">
                      <td>
                        <Link href={`/backoffice/players/${encodeURIComponent(o.playerId)}`}>
                          {o.displayName}
                        </Link>
                      </td>
                      <td>
                        <Badge tone={levelTone(o.level)}>{o.level}</Badge>
                      </td>
                      <td>{o.autoLevel ?? 'Sin datos'}</td>
                      <td>{o.reason}</td>
                      <td className="g-small">{o.changedBy}</td>
                      <td className="g-small">{o.createdAt.toLocaleString('es')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
          )}
        </Card>
      </main>
    </>
  );
}
