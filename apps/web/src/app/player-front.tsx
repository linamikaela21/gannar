'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import type { Match, Selection } from '@gannar/core';
import { Alert, Badge, Button, Card, Field, Logo, type Tone } from '@/components/ui';
import { rejectionMessage } from './player-messages';
import type { PlaceBetResult, PlayerSummary, PlayerView } from '@/server/player-bff';

const OUTCOME_LABEL = { HOME: 'Local', DRAW: 'Empate', AWAY: 'Visitante' } as const;

const STATUS: Record<string, { label: string; tone: Tone }> = {
  RESERVED: { label: 'Reservada', tone: 'neutral' },
  DEBITED: { label: 'Debitada', tone: 'neutral' },
  SETTLED_WON: { label: 'Ganada', tone: 'success' },
  SETTLED_LOST: { label: 'Perdida', tone: 'danger' },
  CANCELLED: { label: 'Cancelada', tone: 'warning' },
  REJECTED: { label: 'Rechazada', tone: 'danger' },
};

type CouponItem = Selection & { label: string };

const toSelection = (i: CouponItem): Selection => ({
  eventId: i.eventId,
  market: i.market,
  odds: i.odds,
  isLive: i.isLive,
});
type Message = { tone: Tone; text: string } | null;

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { 'content-type': 'application/json' },
    cache: 'no-store',
  });
  const body = (await res.json()) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `Error ${String(res.status)}`);
  return body;
}

/** stake × Π odds, rounded down like the server (display only: the server recomputes it). */
function payoutPreview(stake: string, items: CouponItem[]): string {
  const s = Number(stake);
  if (!(s > 0) || items.length === 0) return '—';
  const p = items.reduce((acc, i) => acc * Number(i.odds), s);
  return (Math.floor(p * 100) / 100).toFixed(2);
}

const playerUrl = (id: string) => `/api/player/players/${encodeURIComponent(id)}`;

/** Keeps the selected player in the URL (`?player=`), so a reload shows the same player. */
function rememberPlayer(id: string): void {
  const url = new URL(window.location.href);
  if (id) url.searchParams.set('player', id);
  else url.searchParams.delete('player');
  window.history.replaceState(null, '', url);
}

export function PlayerFront() {
  const [players, setPlayers] = useState<PlayerSummary[]>([]);
  const [playerId, setPlayerId] = useState('');
  const [view, setView] = useState<PlayerView | null>(null);
  const [matches, setMatches] = useState<Match[]>([]);
  const [coupon, setCoupon] = useState<CouponItem[]>([]);
  const [stake, setStake] = useState('10.00');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);

  const refresh = useCallback(async (id: string) => {
    setView(id ? await api<PlayerView>(playerUrl(id)) : null);
  }, []);

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (err) {
      setMessage({ tone: 'danger', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  // Initial load: players, a fresh set of matches (new seed per load) and the first player.
  useEffect(() => {
    const load = { cancelled: false };
    // A function, so the check after each await is not narrowed away by TypeScript.
    const isCancelled = () => load.cancelled;
    void (async () => {
      try {
        const [list, fixtures] = await Promise.all([
          api<PlayerSummary[]>('/api/player/players'),
          api<{ matches: Match[] }>('/api/player/matches'),
        ]);
        if (load.cancelled) return;
        setMatches(fixtures.matches);
        // The player in the URL survives a reload, even if newer players were created since.
        const wanted = new URLSearchParams(window.location.search).get('player');
        const saved = wanted ? await api<PlayerView>(playerUrl(wanted)).catch(() => null) : null;
        if (isCancelled()) return;
        if (saved) {
          setPlayers(list.some((p) => p.id === saved.id) ? list : [saved, ...list]);
          setPlayerId(saved.id);
          setView(saved);
          return;
        }
        setPlayers(list);
        const first = list[0]?.id ?? '';
        setPlayerId(first);
        rememberPlayer(first);
        await refresh(first);
      } catch (err) {
        if (!load.cancelled) setMessage({ tone: 'danger', text: String(err) });
      }
    })();
    return () => {
      load.cancelled = true;
    };
  }, [refresh]);

  const selectPlayer = (id: string) =>
    run(async () => {
      setPlayerId(id);
      rememberPlayer(id);
      setMessage(null);
      await refresh(id);
    });

  const newPlayer = () =>
    run(async () => {
      const { id } = await api<{ id: string }>('/api/player/players', {
        method: 'POST',
        body: '{}',
      });
      setPlayers(await api<PlayerSummary[]>('/api/player/players'));
      setPlayerId(id);
      rememberPlayer(id);
      setCoupon([]);
      setMessage(null);
      await refresh(id);
    });

  const toggle = (m: Match, k: Match['markets'][number]) => {
    setCoupon((items) => {
      const same = items.find((i) => i.eventId === m.eventId);
      const rest = items.filter((i) => i.eventId !== m.eventId);
      if (same?.market === k.market) return rest; // second click removes it
      // One outcome per match: picking another outcome replaces the previous one.
      return [
        ...rest,
        {
          eventId: m.eventId,
          market: k.market,
          odds: k.odds,
          isLive: m.isLive,
          label: `${m.home} – ${m.away}: ${OUTCOME_LABEL[k.outcome]}`,
        },
      ];
    });
  };

  const placeBet = () =>
    run(async () => {
      const sent = coupon;
      const res = await api<PlaceBetResult>('/api/player/bets', {
        method: 'POST',
        body: JSON.stringify({
          playerId,
          stake,
          selections: sent.map(toSelection),
        }),
      });
      if (res.status === 'ACCEPTED') {
        setMessage({ tone: 'success', text: 'Apuesta aceptada' });
        // Remove only what was bet: picks made while the request was in flight stay.
        setCoupon((items) => items.filter((i) => !sent.includes(i)));
      } else {
        setMessage({
          tone: 'danger',
          text: `Apuesta rechazada. ${rejectionMessage(res.reasonCode)}`,
        });
      }
      await refresh(playerId);
    });

  const finish = (reserveId: string) =>
    run(async () => {
      const res = await api<{ status: string; payout: string }>(
        `/api/player/bets/${encodeURIComponent(reserveId)}/finish`,
        { method: 'POST', body: JSON.stringify({ playerId }) },
      );
      setMessage(
        res.status === 'SETTLED_WON'
          ? { tone: 'success', text: `¡Ganaste! Cobrás USD ${res.payout}` }
          : { tone: 'danger', text: 'Apuesta perdida' },
      );
      await refresh(playerId);
    });

  const picked = new Set(coupon.map((i) => `${i.eventId}|${i.market}`));

  return (
    <>
      <header className="g-topbar">
        <Link href="/" className="g-topbar__home">
          <Logo height={28} />
        </Link>
        <span className="g-topbar__user g-row g-row--center">
          <label htmlFor="player" className="g-muted">
            Jugador
          </label>
          <select
            id="player"
            className="g-field__input"
            value={playerId}
            onChange={(e) => void selectPlayer(e.target.value)}
            disabled={busy}
          >
            {players.length === 0 && <option value="">Sin jugadores</option>}
            {players.map((p) => (
              <option key={p.id} value={p.id}>
                {p.displayName}
              </option>
            ))}
          </select>
          <Button variant="secondary" onClick={() => void newPlayer()} disabled={busy}>
            Nuevo jugador
          </Button>
        </span>
      </header>

      <main className="g-page g-player">
        <section className="g-stack">
          <h1 className="g-h1">Partidos</h1>
          {matches.map((m) => (
            <article key={m.eventId} className="g-card g-match" data-testid="match">
              <div className="g-match__teams">
                <strong>{m.home}</strong>
                <span className="g-muted">vs</span>
                <strong>{m.away}</strong>
                {m.isLive && <Badge tone="danger">EN VIVO</Badge>}
              </div>
              <div className="g-match__odds">
                {m.markets.map((k) => {
                  const on = picked.has(`${m.eventId}|${k.market}`);
                  return (
                    <button
                      key={k.market}
                      type="button"
                      className={`g-odd${on ? ' g-odd--on' : ''}`}
                      aria-pressed={on}
                      onClick={() => {
                        toggle(m, k);
                      }}
                    >
                      <span>{OUTCOME_LABEL[k.outcome]}</span>
                      <strong>{k.odds}</strong>
                    </button>
                  );
                })}
              </div>
            </article>
          ))}
        </section>

        <aside className="g-stack">
          <Card title="Saldo">
            <p className="g-balance" data-testid="balance-available">
              {view ? `USD ${view.available}` : '—'}
            </p>
            {view && view.reserved !== '0.00' && (
              <p className="g-muted">Reservado: USD {view.reserved}</p>
            )}
          </Card>

          <Card title={`Cupón (${String(coupon.length)})`}>
            {coupon.length === 0 ? (
              <p className="g-muted">Elegí una cuota para empezar.</p>
            ) : (
              <ul className="g-coupon">
                {coupon.map((i) => (
                  <li key={i.eventId} data-testid="coupon-selection">
                    <span>{i.label}</span>
                    <strong>{i.odds}</strong>
                  </li>
                ))}
              </ul>
            )}
            <div className="g-stack">
              <Field
                id="stake"
                label="Monto"
                inputMode="decimal"
                value={stake}
                onChange={(e) => {
                  setStake(e.target.value);
                }}
              />
              <p className="g-muted">
                Ganancia potencial: <strong>USD {payoutPreview(stake, coupon)}</strong>
              </p>
              <Button
                onClick={() => void placeBet()}
                disabled={busy || !playerId || coupon.length === 0}
              >
                Apostar
              </Button>
            </div>
          </Card>

          <div role="status" aria-live="polite">
            {message && <Alert tone={message.tone}>{message.text}</Alert>}
          </div>
        </aside>

        <section className="g-player__activity">
          <Card title="Actividad">
            {!view || view.activity.length === 0 ? (
              <p className="g-muted">Todavía no hay apuestas.</p>
            ) : (
              <table className="g-table">
                <thead>
                  <tr>
                    <th scope="col">Estado</th>
                    <th scope="col">Selecciones</th>
                    <th scope="col">Monto</th>
                    <th scope="col">Pago</th>
                    <th scope="col">Detalle</th>
                  </tr>
                </thead>
                <tbody>
                  {view.activity.map((a) => {
                    const s = STATUS[a.status] ?? { label: a.status, tone: 'neutral' as const };
                    return (
                      <tr key={a.reserveId} data-testid="activity-row">
                        <td>
                          <Badge tone={s.tone}>{s.label}</Badge>
                        </td>
                        <td>
                          {a.selections.length === 1
                            ? 'Simple'
                            : `Combinada ×${String(a.selections.length)}`}
                        </td>
                        <td>USD {a.stake}</td>
                        <td data-testid="activity-payout">
                          {a.status === 'SETTLED_WON'
                            ? `USD ${a.payout ?? ''}`
                            : `máx. USD ${a.potentialPayout}`}
                        </td>
                        <td>
                          {a.status === 'DEBITED' ? (
                            <Button
                              variant="secondary"
                              onClick={() => void finish(a.reserveId)}
                              disabled={busy}
                            >
                              Finalizar partido
                            </Button>
                          ) : (
                            <span className="g-muted">
                              {a.status === 'REJECTED' ? rejectionMessage(a.reasonCode) : ''}
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </Card>
        </section>
      </main>
    </>
  );
}
