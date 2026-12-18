'use client';

import Link from 'next/link';
import { useRef, useState, useSyncExternalStore, type SyntheticEvent } from 'react';
import { SIM_PROFILES, type SimProfile } from '@gannar/core';
import { Alert, Button, Card, Field } from '@/components/ui';
import { reasonLabel } from '../labels';

const PROFILE_LABEL: Record<SimProfile, string> = {
  casual: 'Casual: pocas apuestas chicas',
  'high-roller': 'High roller: montos altos',
  burst: 'Ráfaga: muchas apuestas seguidas',
  'odds-hunter': 'Cazador de cuotas: combinadas a cuota alta',
  live: 'En vivo: solo partidos en juego',
  'high-exposure': 'Alta exposición: todo al mismo resultado',
};

interface StepResult {
  playerId: string;
  placed: number;
  accepted: number;
  rejected: number;
  settled: number;
  reasons: Record<string, number>;
  available: string;
}

interface Totals extends StepResult {
  ticks: number;
}

const MAX_TICKS = 50;

/**
 * Drives the simulator from the browser: one request per tick to /api/admin/simulator/step,
 * so every request stays short and the run can be stopped between ticks.
 */
export function SimulatorPanel() {
  const [profile, setProfile] = useState<SimProfile>('casual');
  const [ticks, setTicks] = useState('5');
  const [settle, setSettle] = useState(false);
  const [running, setRunning] = useState(false);
  const [totals, setTotals] = useState<Totals | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Locked until hydrated: a pick made before that would be reset by React.
  const hydrated = useSyncExternalStore(
    noop,
    () => true,
    () => false,
  );
  const stop = useRef(false);
  // Read through a function: the Stop button flips it between awaits.
  const stopped = () => stop.current;

  const n = Number(ticks);
  const validTicks = Number.isInteger(n) && n >= 1 && n <= MAX_TICKS;

  async function run(e: SyntheticEvent) {
    e.preventDefault();
    if (!validTicks) return;
    stop.current = false;
    setRunning(true);
    setError(null);
    setTotals(null);
    let acc: Totals | null = null;
    try {
      for (let i = 0; i < n && !stopped(); i++) {
        const res = await fetch('/api/admin/simulator/step', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            profile,
            seed: Math.floor(Math.random() * 1e9) + 1,
            settle: settle && i === n - 1,
            ...(acc ? { playerId: acc.playerId } : {}),
          }),
        });
        if (!res.ok) throw new Error(`HTTP ${String(res.status)}`);
        const step = (await res.json()) as StepResult;
        acc = add(acc, step);
        setTotals(acc);
      }
    } catch (err) {
      console.error(err);
      setError('El simulador se detuvo por un error. Podés volver a correrlo.');
    } finally {
      setRunning(false);
    }
  }

  const reasons = Object.entries(totals?.reasons ?? {});
  let status = 'Listo para correr';
  if (running) status = `Corriendo tick ${String((totals?.ticks ?? 0) + 1)} de ${ticks}…`;
  else if (totals) status = 'Terminado';

  return (
    <>
      <Card title="Escenario">
        <form className="g-stack" onSubmit={(e) => void run(e)}>
          <div className="g-field">
            <label htmlFor="sim-profile" className="g-field__label">
              Perfil
            </label>
            <select
              id="sim-profile"
              className="g-field__input"
              value={profile}
              disabled={running || !hydrated}
              onChange={(e) => {
                setProfile(e.target.value as SimProfile);
              }}
            >
              {SIM_PROFILES.map((p) => (
                <option key={p} value={p}>
                  {PROFILE_LABEL[p]}
                </option>
              ))}
            </select>
          </div>
          <Field
            id="sim-ticks"
            label="Ticks"
            type="number"
            min={1}
            max={MAX_TICKS}
            value={ticks}
            disabled={running || !hydrated}
            onChange={(e) => {
              setTicks(e.target.value);
            }}
            {...(validTicks ? {} : { error: `Entre 1 y ${String(MAX_TICKS)}.` })}
          />
          <label>
            <input
              type="checkbox"
              checked={settle}
              disabled={running || !hydrated}
              onChange={(e) => {
                setSettle(e.target.checked);
              }}
            />{' '}
            Liquidar apuestas abiertas al terminar
          </label>
          <div>
            {running ? (
              <Button
                variant="secondary"
                onClick={() => {
                  stop.current = true;
                }}
              >
                Detener
              </Button>
            ) : (
              <Button type="submit" disabled={!validTicks || !hydrated}>
                Correr escenario
              </Button>
            )}
          </div>
        </form>
      </Card>

      {error && <Alert tone="danger">{error}</Alert>}

      <Card title="Resultado">
        <p data-testid="sim-status">{status}</p>
        {totals && (
          <>
            <div className="g-metrics">
              <Metric label="Apuestas" testId="sim-placed" value={totals.placed} />
              <Metric label="Aceptadas" testId="sim-accepted" value={totals.accepted} />
              <Metric label="Rechazadas" testId="sim-rejected" value={totals.rejected} />
              <Metric label="Liquidadas" testId="sim-settled" value={totals.settled} />
              <Metric label="Saldo disponible" testId="sim-available" value={totals.available} />
            </div>
            {reasons.length > 0 && (
              <p>
                Motivos de rechazo:{' '}
                {reasons
                  .map(([code, count]) => `${reasonLabel(code)} (${String(count)})`)
                  .join(', ')}
              </p>
            )}
            <Link href={`/backoffice/players/${encodeURIComponent(totals.playerId)}`}>
              Ver jugador
            </Link>
          </>
        )}
      </Card>
    </>
  );
}

const noop = () => () => undefined;

function Metric({
  label,
  testId,
  value,
}: Readonly<{ label: string; testId: string; value: number | string }>) {
  return (
    <div className="g-card g-metric">
      <span className="g-muted">{label}</span>
      <strong data-testid={testId}>{value}</strong>
    </div>
  );
}

function add(acc: Totals | null, step: StepResult): Totals {
  const reasons = { ...(acc?.reasons ?? {}) };
  for (const [k, v] of Object.entries(step.reasons)) reasons[k] = (reasons[k] ?? 0) + v;
  return {
    playerId: step.playerId,
    ticks: (acc?.ticks ?? 0) + 1,
    placed: (acc?.placed ?? 0) + step.placed,
    accepted: (acc?.accepted ?? 0) + step.accepted,
    rejected: (acc?.rejected ?? 0) + step.rejected,
    settled: (acc?.settled ?? 0) + step.settled,
    reasons,
    available: step.available,
  };
}
