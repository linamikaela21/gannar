'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { RISK_LEVELS, type RiskLevel } from '@gannar/core';
import { Alert, Button, Field } from '@/components/ui';

const ERROR_TEXT: Record<string, string> = {
  'reason is required': 'Escribí el motivo del cambio.',
  'unknown player': 'El jugador no existe.',
};

/** ADMIN only: fixes the player's level (or returns it to automatic) with a reason. */
export function LevelOverrideForm({
  playerId,
  current,
}: Readonly<{ playerId: string; current: RiskLevel | null }>) {
  const router = useRouter();
  const [level, setLevel] = useState<string>(current ?? '');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: { preventDefault: () => void }) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/players/${encodeURIComponent(playerId)}/level`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ level: level || null, reason }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { errors?: string[] };
        setError(
          body.errors?.map((m) => ERROR_TEXT[m] ?? m).join(' ') ??
            'No se pudo guardar. Probá de nuevo en un momento.',
        );
        return;
      }
      setReason('');
      router.refresh();
    } catch (err) {
      console.error(err);
      setError('No se pudo guardar. Probá de nuevo en un momento.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="g-stack" onSubmit={(e) => void submit(e)}>
      {error && (
        <Alert tone="danger">
          <span role="alert">{error}</span>
        </Alert>
      )}
      <div className="g-field">
        <label htmlFor="level-override" className="g-field__label">
          Nivel fijo
        </label>
        <select
          id="level-override"
          className="g-field__input"
          value={level}
          onChange={(e) => {
            setLevel(e.target.value);
          }}
        >
          <option value="">Automático (según su actividad)</option>
          {RISK_LEVELS.map((l) => (
            <option key={l} value={l}>
              {l}
            </option>
          ))}
        </select>
      </div>
      <Field
        id="level-reason"
        label="Motivo"
        value={reason}
        required
        onChange={(e) => {
          setReason(e.target.value);
        }}
      />
      <div>
        <Button type="submit" disabled={busy || !reason.trim()}>
          Guardar nivel
        </Button>
      </div>
    </form>
  );
}
