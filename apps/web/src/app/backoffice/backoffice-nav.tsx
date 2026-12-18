import Link from 'next/link';
import { Badge, Logo } from '@/components/ui';
import { hasRole } from '@/server/backoffice-roles';
import type { BackofficeUser } from '@/server/backoffice-session';

export function BackofficeNav({ user }: Readonly<{ user: BackofficeUser }>) {
  return (
    <nav className="g-topbar">
      <Logo height={28} />
      <Link href="/backoffice">Inicio</Link>
      {hasRole(user.roles, 'ADMIN') && <Link href="/backoffice/admin">Administración</Link>}
      <span className="g-topbar__user">
        {user.name}{' '}
        <span data-testid="backoffice-role">
          <Badge>{user.roles.join(', ')}</Badge>
        </span>
      </span>
      {/* Plain anchor: logout is an SDK route, not a client-side navigation. */}
      <a href="/auth/logout">Cerrar sesión</a>
    </nav>
  );
}

export function Forbidden({ user }: Readonly<{ user: BackofficeUser }>) {
  return (
    <>
      <BackofficeNav user={user} />
      <main className="g-page">
        <h1>Acceso denegado</h1>
        <p>Tu usuario no tiene el rol necesario para esta sección.</p>
      </main>
    </>
  );
}
