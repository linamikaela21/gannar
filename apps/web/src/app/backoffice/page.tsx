import { requireBackofficePage } from '@/server/backoffice-session';
import { BackofficeNav, Forbidden } from './backoffice-nav';

export default async function BackofficePage() {
  const { user, allowed } = await requireBackofficePage('/backoffice', 'OPERATOR');
  if (!allowed) return <Forbidden user={user} />;
  return (
    <>
      <BackofficeNav user={user} />
      <main className="g-page">
        <h1>Back office</h1>
      </main>
    </>
  );
}
