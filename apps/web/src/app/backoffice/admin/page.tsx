import { requireBackofficePage } from '@/server/backoffice-session';
import { BackofficeNav, Forbidden } from '../backoffice-nav';

export default async function AdminPage() {
  const { user, allowed } = await requireBackofficePage('/backoffice/admin', 'ADMIN');
  if (!allowed) return <Forbidden user={user} />;
  return (
    <>
      <BackofficeNav user={user} />
      <main>
        <h1>Administración</h1>
      </main>
    </>
  );
}
