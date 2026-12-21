import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';
import { Button, Card } from '@/components/ui';
import { ROLES, authMode } from '@/server/backoffice-roles';

export const metadata: Metadata = {
  title: 'Ingresar — GANNAR',
  robots: { index: false, follow: false },
};

/** AUTH_MODE=test only: role picker. With Auth0 the proxy answers /auth/login before this page. */
export default async function TestLoginPage({
  searchParams,
}: Readonly<{ searchParams: Promise<{ returnTo?: string }> }>) {
  // AUTH_MODE is read at request time, not at build time.
  await connection();
  if (authMode(process.env) !== 'test') notFound();
  const { returnTo = '/backoffice' } = await searchParams;
  return (
    <main className="g-page">
      <Card title="Ingreso de prueba">
        <form method="post" action="/auth/test-login" className="g-row">
          <input type="hidden" name="returnTo" value={returnTo} />
          {ROLES.map((role) => (
            <Button key={role} type="submit" name="role" value={role}>
              {role}
            </Button>
          ))}
        </form>
      </Card>
    </main>
  );
}
