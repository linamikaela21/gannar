'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Selection } from '@gannar/core';
import { Alert, Badge, Button, Card, Field, Logo, type Tone } from '@/components/ui';
import { rejectionMessage } from './player-messages';
import type { DemoMatchView, PlaceBetResult, PlayerSummary, PlayerView } from '@/server/player-bff';

type Match = DemoMatchView;
type MatchesResponse = { now: string; matches: Match[] };
/** Matches and the open bets refresh this often; a kick-off or an end refreshes at once. */
const POLL_MS = 10_000;
/** An accepted bet's toast closes by itself after this long; a rejection waits to be closed. */
const TOAST_MS = 4_000;

const OUTCOME_LABEL = { HOME: 'Local', DRAW: 'Empate', AWAY: 'Visitante' } as const;

const STATUS: Record<string, { label: string; tone: Tone }> = {
  RESERVED: { label: 'Reservada', tone: 'neutral' },
  DEBITED: { label: 'En juego', tone: 'neutral' },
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

/** `m:ss` until `target`, from the server-corrected clock. */
function countdown(target: string, now: number): string {
  const s = Math.max(0, Math.ceil((Date.parse(target) - now) / 1000));
  return `${String(Math.floor(s / 60))}:${String(s % 60).padStart(2, '0')}`;
}

/** The state the clock says the match is in, which can be ahead of the last fetch. */
function stateAt(m: Match, now: number): Match['state'] {
  if (now < Date.parse(m.startsAt)) return 'UPCOMING';
  if (now < Date.parse(m.endsAt)) return 'LIVE';
  return 'FINISHED';
}

function MatchClock({ m, now }: { m: Match; now: number }) {
  const state = stateAt(m, now);
  if (state === 'UPCOMING') {
    return <Badge tone="neutral">Empieza en {countdown(m.startsAt, now)}</Badge>;
  }
  if (state === 'LIVE') {
    return <Badge tone="danger">EN VIVO · termina en {countdown(m.endsAt, now)}</Badge>;
  }
  return (
    <Badge tone="success">
      {m.outcome ? `Terminado · ${OUTCOME_LABEL[m.outcome]}` : 'Terminado · liquidando'}
    </Badge>
  );
}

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
  /** Server time minus browser time, so countdowns follow the server clock. */
  const [offset, setOffset] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const fetchedAt = useRef(0);
  /** False until the first matches arrive: the list keeps its height so nothing jumps (CLS). */
  const [loaded, setLoaded] = useState(false);

  // Success is a confirmation: it goes away by itself. A rejection explains why, so it stays.
  useEffect(() => {
    if (message?.tone !== 'success') return;
    const timer = setTimeout(() => {
      setMessage(null);
    }, TOAST_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [message]);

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

  const loadMatches = useCallback(async () => {
    const res = await api<MatchesResponse>('/api/player/matches');
    fetchedAt.current = Date.parse(res.now);
    setOffset(Date.parse(res.now) - Date.now());
    setMatches(res.matches);
    setLoaded(true);
    // A pick whose market closed (kick-off, end) leaves the coupon.
    const open = new Set(
      res.matches.flatMap((m) => m.markets.map((k) => `${m.eventId}|${k.market}`)),
    );
    setCoupon((items) => items.filter((i) => open.has(`${i.eventId}|${i.market}`)));
  }, []);

  // Initial load: players, the scheduled matches and the first player.
  useEffect(() => {
    const load = { cancelled: false };
    // A function, so the check after each await is not narrowed away by TypeScript.
    const isCancelled = () => load.cancelled;
    void (async () => {
      try {
        const [list] = await Promise.all([
          api<PlayerSummary[]>('/api/player/players'),
          loadMatches(),
        ]);
        if (load.cancelled) return;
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
  }, [refresh, loadMatches]);

  // The clock: every second for the countdowns; a kick-off or an end since the last fetch, or
  // POLL_MS without one, reloads the matches and the selected player's bets.
  useEffect(() => {
    const timer = setInterval(() => {
      const t = Date.now() + offset;
      setNow(t);
      const boundary = matches.some((m) => stateAt(m, t) !== stateAt(m, fetchedAt.current));
      const pending = matches.some((m) => m.state === 'FINISHED' && !m.outcome);
      if (fetchedAt.current === 0) return;
      const since = t - fetchedAt.current;
      if (boundary || (pending && since >= 3000) || since >= POLL_MS) {
        fetchedAt.current = t; // no second fetch while this one runs
        void loadMatches()
          .then(() => (playerId ? refresh(playerId) : undefined))
          .catch(() => undefined);
      }
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [matches, offset, playerId, loadMatches, refresh]);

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
    setMessage(null); // a new pick starts a new coupon: the last result no longer applies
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
          label: `${m.home} – ${m.away}: ${OUTCOME_LABEL[k.outcome]}${m.isLive ? ' (en vivo)' : ''}`,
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

  const showCoupon = () => {
    const input = document.getElementById('stake');
    input?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    input?.focus({ preventScroll: true });
  };

  const picked = new Set(coupon.map((i) => `${i.eventId}|${i.market}`));

  return (
    <>
      <header className="g-topbar">
        <Link href="/" className="g-topbar__home">
          <Logo height={28} />
        </Link>
        <span className="g-topbar__user g-row g-row--center">
          <label htmlFor="player" className="g-muted g-topbar__label">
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
        <section className={`g-stack${loaded ? '' : ' g-matches--loading'}`}>
          <h1 className="g-h1">Partidos</h1>
          {matches.map((m) => (
            <article key={m.eventId} className="g-card g-match" data-testid="match">
              <div className="g-match__teams">
                <strong>{m.home}</strong>
                <span className="g-muted">vs</span>
                <strong>{m.away}</strong>
                <MatchClock m={m} now={now} />
              </div>
              <div className="g-match__odds">
                {m.markets.length === 0 && <span className="g-muted">Sin mercados abiertos</span>}
                {m.markets.map((k) => {
                  const on = picked.has(`${m.eventId}|${k.market}`);
                  return (
                    <button
                      key={k.market}
                      type="button"
                      className={`g-odd${on ? ' g-odd--on' : ''}`}
                      aria-pressed={on}
                      disabled={stateAt(m, now) !== m.state}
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

        <aside className="g-stack" id="cupon">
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
        </aside>

        <section className="g-player__activity">
          <Card title="Actividad">
            {!view || view.activity.length === 0 ? (
              <p className="g-muted">Todavía no hay apuestas.</p>
            ) : (
              <table className="g-table g-table--stack">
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
                        <td data-label="Estado">
                          <Badge tone={s.tone}>{s.label}</Badge>
                        </td>
                        <td data-label="Selecciones">
                          {a.selections.length === 1
                            ? 'Simple'
                            : `Combinada ×${String(a.selections.length)}`}
                        </td>
                        <td data-label="Monto">USD {a.stake}</td>
                        <td data-label="Pago" data-testid="activity-payout">
                          {a.status === 'SETTLED_WON'
                            ? `USD ${a.payout ?? ''}`
                            : `máx. USD ${a.potentialPayout}`}
                        </td>
                        <td data-label="Detalle">
                          <span className="g-muted">
                            {a.status === 'REJECTED'
                              ? rejectionMessage(a.reasonCode)
                              : a.status === 'DEBITED'
                                ? 'Se liquida al terminar el partido'
                                : ''}
                          </span>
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

      {/* Phones: the coupon sits below the matches, so this bar keeps it one tap away. */}
      <div className="g-couponbar" data-testid="coupon-bar">
        <span>
          <strong>Cupón ({coupon.length})</strong>
          <span className="g-muted g-small"> · Gana USD {payoutPreview(stake, coupon)}</span>
        </span>
        <Button onClick={showCoupon} disabled={coupon.length === 0}>
          Ver cupón
        </Button>
      </div>

      {/* Fixed above the coupon bar, so the result is seen wherever the page is scrolled. */}
      <div className="g-toast" role="status" aria-live="polite">
        {message && (
          <Alert
            tone={message.tone}
            {...(message.tone === 'success'
              ? {}
              : {
                  onClose: () => {
                    setMessage(null);
                  },
                })}
          >
            {message.text}
          </Alert>
        )}
      </div>
    </>
  );
}
