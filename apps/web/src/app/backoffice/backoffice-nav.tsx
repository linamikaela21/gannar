import Link from 'next/link';
import { hasRole } from '@/server/backoffice-roles';
import type { BackofficeUser } from '@/server/backoffice-session';

export function BackofficeNav({ user }: Readonly<{ user: BackofficeUser }>) {
  return (
    <nav>
      <span>{user.name}</span> · <span data-testid="backoffice-role">{user.roles.join(', ')}</span>
      {' · '}
      <Link href="/backoffice">Inicio</Link>
      {hasRole(user.roles, 'ADMIN') && (
        <>
          {' · '}
          <Link href="/backoffice/admin">Administración</Link>
        </>
      )}
      {' · '}
      {/* Plain anchor: logout is an SDK route, not a client-side navigation. */}
      <a href="/auth/logout">Cerrar sesión</a>
    </nav>
  );
}

export function Forbidden({ user }: Readonly<{ user: BackofficeUser }>) {
  return (
    <>
      <BackofficeNav user={user} />
      <main>
        <h1>Acceso denegado</h1>
        <p>Tu usuario no tiene el rol necesario para esta sección.</p>
      </main>
    </>
  );
}
