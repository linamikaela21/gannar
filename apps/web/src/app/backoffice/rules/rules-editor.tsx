'use client';

import { useEffect, useState } from 'react';
import type { ConfigChange, RiskConfig } from '@gannar/core';
import { Alert, Button, Card, Field, TableScroll } from '@/components/ui';
import { Pager, useCursorPages, usePolling } from '../dashboard';
import { changeText, fieldsToConfig, ruleErrorText, ruleFields } from './rules-form';

interface Current {
  version: number;
  config: RiskConfig;
}

interface HistoryItem {
  version: number;
  changedBy: string;
  reason: string;
  createdAt: string;
  changes: ConfigChange[];
}

const asHistory = (b: unknown) => b as { items: HistoryItem[]; nextCursor: string | null };

async function fetchRules(): Promise<Current> {
  const res = await fetch('/api/admin/rules', { cache: 'no-store' });
  if (!res.ok) throw new Error(`HTTP ${String(res.status)}`);
  return (await res.json()) as Current;
}

/**
 * Form over every rule; publishing creates a new version (the old ones stay in the history).
 * Only an ADMIN publishes; an OPERATOR sees the same values read only (the API refuses too).
 */
export function RulesEditor({ canPublish }: Readonly<{ canPublish: boolean }>) {
  const [current, setCurrent] = useState<Current | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [saved, setSaved] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  const apply = (body: Current) => {
    setCurrent(body);
    setValues(Object.fromEntries(ruleFields(body.config).map((f) => [f.path, f.value])));
  };

  useEffect(() => {
    const state = { stopped: false };
    fetchRules().then(
      (body) => {
        if (!state.stopped) apply(body);
      },
      (err: unknown) => {
        if (state.stopped) return;
        console.error(err);
        setErrors(['No se pudieron cargar las reglas. Recargá la página.']);
      },
    );
    return () => {
      state.stopped = true;
    };
  }, []);

  const submit = async (e: { preventDefault: () => void }) => {
    e.preventDefault();
    if (!current) return;
    setBusy(true);
    setErrors([]);
    setSaved(null);
    try {
      const res = await fetch('/api/admin/rules', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ config: fieldsToConfig(values, current.config), reason }),
      });
      const body = (await res.json()) as { version?: number; errors?: string[] };
      if (!res.ok) {
        setErrors(
          body.errors?.map(ruleErrorText) ?? ['No se pudo publicar. Probá de nuevo en un momento.'],
        );
        return;
      }
      setSaved(body.version ?? null);
      setReason('');
      apply(await fetchRules());
    } catch (err) {
      console.error(err);
      setErrors(['No se pudo publicar. Probá de nuevo en un momento.']);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      title={
        <>
          Versión vigente: <span data-testid="rules-version">{current?.version ?? '—'}</span>
        </>
      }
    >
      <form className="g-stack" onSubmit={(e) => void submit(e)}>
        {!canPublish && (
          <Alert tone="neutral">
            <span data-testid="rules-readonly">
              Solo un ADMIN puede publicar una nueva versión de las reglas. Acá ves las vigentes y
              su historial.
            </span>
          </Alert>
        )}
        {errors.length > 0 && (
          <Alert tone="danger">
            <span role="alert" data-testid="rules-errors">
              {errors.join(' ')}
            </span>
          </Alert>
        )}
        {saved !== null && <Alert tone="success">Publicada la versión {saved}.</Alert>}
        <div className="g-rules-grid">
          {current &&
            ruleFields(current.config).map((f) => (
              <Field
                key={f.path}
                id={`rule-${f.path}`}
                label={f.label}
                value={values[f.path] ?? ''}
                readOnly={f.readOnly}
                disabled={!canPublish}
                inputMode={f.kind === 'number' ? 'numeric' : 'decimal'}
                onChange={(e) => {
                  setValues((v) => ({ ...v, [f.path]: e.target.value }));
                }}
              />
            ))}
        </div>
        {canPublish && (
          <>
            <Field
              id="rules-reason"
              label="Motivo del cambio"
              value={reason}
              required
              onChange={(e) => {
                setReason(e.target.value);
              }}
            />
            <div>
              <Button type="submit" disabled={!current || busy || !reason.trim()}>
                Publicar nueva versión
              </Button>
            </div>
          </>
        )}
      </form>
    </Card>
  );
}

/** Version history with each change's diff (polled, so a publish shows up on its own). */
export function RulesHistory() {
  const pages = useCursorPages('/api/admin/rules/history?limit=10');
  const { data, error } = usePolling(pages.url, asHistory);
  return (
    <Card title="Historial">
      {error && <Alert tone="warning">No se pudo actualizar. {error}</Alert>}
      <TableScroll label="Historial de versiones">
        <table className="g-table">
          <thead>
            <tr>
              <th scope="col">Versión</th>
              <th scope="col">Fecha</th>
              <th scope="col">Autor</th>
              <th scope="col">Motivo</th>
              <th scope="col">Cambios</th>
            </tr>
          </thead>
          <tbody>
            {data?.items.map((h) => (
              <tr key={h.version} data-testid="history-row">
                <td>v{h.version}</td>
                <td className="g-small">{new Date(h.createdAt).toLocaleString('es')}</td>
                <td>{h.changedBy}</td>
                <td>{h.reason}</td>
                <td className="g-small">
                  {h.changes.length === 0 ? (
                    <span className="g-muted">Versión inicial</span>
                  ) : (
                    <ul className="g-diff">
                      {h.changes.map((c) => (
                        <li key={c.path}>{changeText(c)}</li>
                      ))}
                    </ul>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
      <Pager
        page={pages.page}
        nextCursor={data?.nextCursor}
        onPrev={pages.prev}
        onNext={pages.next}
      />
    </Card>
  );
}
