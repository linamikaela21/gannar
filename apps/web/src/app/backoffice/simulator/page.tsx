import { requireBackofficePage } from '@/server/backoffice-session';
import { BackofficeNav, Forbidden } from '../backoffice-nav';
import { SimulatorPanel } from './simulator-panel';

export default async function SimulatorPage() {
  const { user, allowed } = await requireBackofficePage('/backoffice/simulator', 'OPERATOR');
  if (!allowed) return <Forbidden user={user} />;
  return (
    <>
      <BackofficeNav user={user} />
      <main className="g-page g-stack">
        <h1>Simulador de actividad</h1>
        <SimulatorPanel />
      </main>
    </>
  );
}
