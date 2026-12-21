import { hasRole } from '@/server/backoffice-roles';
import { requireBackofficePage } from '@/server/backoffice-session';
import { BackofficeNav, Forbidden } from '../backoffice-nav';
import { RulesEditor, RulesHistory } from './rules-editor';

export default async function RulesPage() {
  const { user, allowed } = await requireBackofficePage('/backoffice/rules', 'OPERATOR');
  if (!allowed) return <Forbidden user={user} />;
  return (
    <>
      <BackofficeNav user={user} />
      <main className="g-page g-stack">
        <h1>Reglas de riesgo</h1>
        <RulesEditor canPublish={hasRole(user.roles, 'ADMIN')} />
        <RulesHistory />
      </main>
    </>
  );
}
