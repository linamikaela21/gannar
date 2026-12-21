'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { BackofficeMetrics, BackofficePlayer, DecisionSummary, Page } from '@gannar/db';
import { Alert, Badge, Button, Card, TableScroll } from '@/components/ui';
import { cursorView, popCursor, pushCursor, type CursorState } from './cursor-pages';
import { levelTone, reasonLabel, type SignalRow } from './labels';

/** Polling interval (ADR-2: serverless has no persistent connections, 2–3 s is enough). */
const POLL_MS = 2500;

/**
 * Fetches `url` now and every POLL_MS while the tab is visible. Keeps the last good data on
 * a failed poll and reports the error instead of blanking the screen.
 */
export function usePolling<T>(
  url: string,
  /** The API's JSON shape (trusted: same-origin back office API). */
  read: (body: unknown) => T,
): { data: T | null; error: string | null } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const state = { stopped: false };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      if (document.visibilityState === 'visible') {
        try {
          const res = await fetch(url, { cache: 'no-store' });
          if (!res.ok) throw new Error(`HTTP ${String(res.status)}`);
          const body = read(await res.json());
          if (!state.stopped) {
            setData(body);
            setError(null);
          }
        } catch (err) {
          if (!state.stopped) setError('Reintentando…');
          console.error(err);
        }
      }
      if (!state.stopped) timer = setTimeout(() => void tick(), POLL_MS);
    };
    void tick();
    return () => {
      state.stopped = true;
      clearTimeout(timer);
    };
  }, [url, read]);

  return { data, error };
}

// Module-level so their identity is stable (they are effect dependencies).
const asMetrics = (b: unknown) => b as BackofficeMetrics;
const asPlayers = (b: unknown) => b as Page<BackofficePlayer>;
const asDecisions = (b: unknown) => b as Page<DecisionSummary>;

/** Cursor pagination for `base`; switching base (another player) starts again at page 1. */
export function useCursorPages(base: string) {
  const [state, setState] = useState<CursorState>({ base, stack: [] });
  return {
    ...cursorView(state, base),
    next: (c: string) => {
      setState((s) => pushCursor(s, base, c));
    },
    prev: () => {
      setState((s) => popCursor(s, base));
    },
  };
}

export function Pager({
  page,
  nextCursor,
  onPrev,
  onNext,
}: Readonly<{
  page: number;
  nextCursor: string | null | undefined;
  onPrev: () => void;
  onNext: (c: string) => void;
}>) {
  return (
    <div className="g-row g-row--center g-pager">
      <Button variant="secondary" disabled={page === 1} onClick={onPrev}>
        Anterior
      </Button>
      <span className="g-muted">Página {page}</span>
      <Button
        variant="secondary"
        disabled={!nextCursor}
        onClick={() => {
          if (nextCursor) onNext(nextCursor);
        }}
      >
        Siguiente
      </Button>
    </div>
  );
}

function Metric({ id, label, value }: Readonly<{ id: string; label: string; value: string }>) {
  return (
    <div className="g-card g-metric" data-testid={`metric-${id}`}>
      <span className="g-muted">{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

export function MetricsPanel() {
  const { data: m, error } = usePolling('/api/admin/metrics', asMetrics);
  return (
    <section className="g-stack">
      <h2 className="g-h1">Últimos {m?.windowMinutes ?? 5} minutos</h2>
      {error && <Alert tone="warning">No se pudo actualizar. {error}</Alert>}
      <div className="g-metrics g-metrics--six">
        <Metric id="decisions" label="Decisiones" value={String(m?.decisions ?? '—')} />
        <Metric id="accepted" label="Aceptadas" value={String(m?.accepted ?? '—')} />
        <Metric id="reject-rate" label="Rechazo" value={m ? `${String(m.rejectRatePct)} %` : '—'} />
        <Metric
          id="latency"
          label="Latencia p50 / p95"
          value={m ? `${m.latencyP50Ms.toFixed(1)} / ${m.latencyP95Ms.toFixed(1)} ms` : '—'}
        />
        <Metric id="open-bets" label="Apuestas abiertas" value={String(m?.openBets ?? '—')} />
        <Metric
          id="exposure"
          label="Exposición global"
          value={m ? `USD ${m.globalExposure}` : '—'}
        />
      </div>
      {m && m.topReasons.length > 0 && (
        <p className="g-muted">
          Motivos de rechazo:{' '}
          {m.topReasons.map((r) => `${reasonLabel(r.reasonCode)} (${String(r.count)})`).join(' · ')}
        </p>
      )}
    </section>
  );
}

export function PlayersTable() {
  const pages = useCursorPages('/api/admin/players?limit=10');
  const { data, error } = usePolling(pages.url, asPlayers);
  return (
    <Card title="Jugadores">
      {error && <Alert tone="warning">No se pudo actualizar. {error}</Alert>}
      <TableScroll label="Jugadores">
        <table className="g-table">
          <thead>
            <tr>
              <th scope="col">Jugador</th>
              <th scope="col">Nivel</th>
              <th scope="col">Score</th>
              <th scope="col">Solicitudes</th>
              <th scope="col">Aceptadas / rechazadas</th>
              <th scope="col">Exposición abierta</th>
              <th scope="col">Saldo</th>
            </tr>
          </thead>
          <tbody>
            {data?.items.map((p) => (
              <tr key={p.id} data-testid="player-row">
                <td>
                  <Link href={`/backoffice/players/${encodeURIComponent(p.id)}`}>
                    {p.displayName}
                  </Link>
                  <div className="g-muted g-small">{p.id}</div>
                </td>
                <td data-testid="player-level">
                  <Badge tone={levelTone(p.level)}>{p.level ?? 'Sin datos'}</Badge>
                </td>
                <td>{p.score ?? '—'}</td>
                <td>{p.requestsAnalyzed}</td>
                <td>
                  {p.accepted} / {p.rejected}
                </td>
                <td>USD {p.openLiability}</td>
                <td>USD {p.available}</td>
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

export function DecisionsTable({ playerId }: Readonly<{ playerId?: string }>) {
  const base = playerId
    ? `/api/admin/decisions?limit=10&playerId=${encodeURIComponent(playerId)}`
    : '/api/admin/decisions?limit=10';
  const pages = useCursorPages(base);
  const { data, error } = usePolling(pages.url, asDecisions);
  return (
    <Card title="Decisiones">
      {error && <Alert tone="warning">No se pudo actualizar. {error}</Alert>}
      <TableScroll label="Decisiones">
        <table className="g-table">
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">Resultado</th>
              <th scope="col">Motivo</th>
              <th scope="col">Nivel / score</th>
              {!playerId && <th scope="col">Jugador</th>}
              <th scope="col">Latencia</th>
              <th scope="col" />
            </tr>
          </thead>
          <tbody>
            {data?.items.map((d) => (
              <tr key={d.id} data-testid="decision-row">
                <td>{d.id}</td>
                <td>
                  <Badge tone={d.outcome === 'ACCEPTED' ? 'success' : 'danger'}>{d.outcome}</Badge>
                </td>
                <td>{reasonLabel(d.reasonCode)}</td>
                <td>
                  <Badge tone={levelTone(d.level)}>{d.level ?? '—'}</Badge> {d.score ?? ''}
                </td>
                {!playerId && <td className="g-small">{d.playerId}</td>}
                <td>{d.latencyMs.toFixed(1)} ms</td>
                <td>
                  <Link href={`/backoffice/decisions/${String(d.id)}`}>Ver explicación</Link>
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

/** Signals table, shared by the player page and the decision explanation. */
export function SignalsCard({
  signals,
  title = 'Señales',
}: Readonly<{ signals: SignalRow[]; title?: string }>) {
  return (
    <Card title={title}>
      {signals.length === 0 ? (
        <p className="g-muted">Todavía no hay solicitudes analizadas.</p>
      ) : (
        <TableScroll label="Señales">
          <table className="g-table">
            <thead>
              <tr>
                <th scope="col">Señal</th>
                <th scope="col">Intensidad</th>
                <th scope="col">Peso</th>
                <th scope="col">Puntos</th>
                <th scope="col">Detalle</th>
              </tr>
            </thead>
            <tbody>
              {signals.map((s) => (
                <tr key={s.name}>
                  <td>{s.label}</td>
                  <td>
                    <span className="g-bar" aria-hidden="true">
                      <span style={{ width: `${String(s.pct)}%` }} />
                    </span>{' '}
                    {s.pct.toFixed(0)} %
                  </td>
                  <td>{s.weight}</td>
                  <td>{s.points}</td>
                  <td className="g-muted g-small">{s.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      )}
    </Card>
  );
}
