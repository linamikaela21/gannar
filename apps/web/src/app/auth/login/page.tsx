import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { ROLES, authMode } from '@/server/backoffice-roles';

/** AUTH_MODE=test only: role picker. With Auth0 the proxy answers /auth/login before this page. */
export default async function TestLoginPage({
  searchParams,
}: Readonly<{ searchParams: Promise<{ returnTo?: string }> }>) {
  // AUTH_MODE is read at request time, not at build time.
  await connection();
  if (authMode(process.env) !== 'test') notFound();
  const { returnTo = '/backoffice' } = await searchParams;
  return (
    <main>
      <h1>Ingreso de prueba</h1>
      <form method="post" action="/auth/test-login">
        <input type="hidden" name="returnTo" value={returnTo} />
        {ROLES.map((role) => (
          <button key={role} type="submit" name="role" value={role}>
            {role}
          </button>
        ))}
      </form>
    </main>
  );
}
