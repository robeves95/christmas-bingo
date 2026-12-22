import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { fullRows, toGo } from '../../../shared/cards.ts';
import type { Me, PlayerView, PrizeKind, PublicRound, PublicState } from '../../../shared/types.ts';
import { PRIZE_LABEL } from '../../../shared/types.ts';
import { Ball, Logo } from '../shared/Logo.tsx';
import { usePlayerView, useServerNow } from '../shared/live.ts';
import { money } from '../shared/money.ts';
import { playBuzzer, playFanfare, playPop, unlockSound } from '../shared/sound.ts';

const CODE_KEY = 'bb.code';
/** The ticket code: from the QR link (/t/CODE), else the one this phone used last. */
function findCode(): string | null {
  const m = location.pathname.match(/^\/t\/([A-Za-z0-9]+)/);
  const fromUrl = m?.[1] ?? new URLSearchParams(location.search).get('t');
  if (fromUrl) { localStorage.setItem(CODE_KEY, fromUrl.toUpperCase()); return fromUrl.toUpperCase(); }
  return localStorage.getItem(CODE_KEY);
}

async function post<T>(code: string, action: string, body: unknown): Promise<T> {
  const res = await fetch(`/api/play/${encodeURIComponent(code)}/${action}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? 'That did not work. Try again.');
  return data as T;
}

/** Keeps the phone awake while the bingo is on (where the browser allows it). */
function useWakeLock() {
  useEffect(() => {
    type Lock = { release(): Promise<void> };
    let lock: Lock | null = null;
    const nav = navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<Lock> } };
    const get = () => { if (document.visibilityState === 'visible') nav.wakeLock?.request('screen').then((l) => { lock = l; }).catch(() => undefined); };
    get();
    document.addEventListener('visibilitychange', get);
    return () => { document.removeEventListener('visibilitychange', get); void lock?.release().catch(() => undefined); };
  }, []);
}

export function Play() {
  const [code] = useState(findCode);
  const { view, setView, online, error, offset } = usePlayerView(code);
  useWakeLock();

  if (!code) { location.replace('/'); return null; }
  if (error) {
    return (
      <main className="p-page p-center">
        <Logo className="p-logo" />
        <div className="p-card p-oops">
          <h1>Hmm.</h1>
          <p>{error}</p>
          <a className="p-btn" href="/" onClick={() => localStorage.removeItem(CODE_KEY)}>Type a ticket code</a>
        </div>
      </main>
    );
  }
  if (!view) return <main className="p-page p-center"><Logo className="p-logo" /><p className="p-wait">Finding your ticket…</p></main>;
  return (
    <>
      {!online && <div className="p-offline">Reconnecting…</div>}
      {view.me.name
        ? <Game code={code} view={view} setView={setView} offset={offset} />
        : <Join code={code} view={view} setView={setView} />}
    </>
  );
}

function Join({ code, view, setView }: { code: string; view: PlayerView; setView: (v: PlayerView) => void }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  return (
    <main className="p-page p-center">
      <Logo className="p-logo" />
      <form className="p-card" onSubmit={async (e) => {
        e.preventDefault();
        unlockSound();
        setBusy(true); setErr('');
        try { setView(await post<PlayerView>(code, 'join', { name })); }
        catch (e2) { setErr((e2 as Error).message); }
        finally { setBusy(false); }
      }}>
        <span className="p-eyebrow">Ticket {view.me.ticketNo}</span>
        <h1>What's your name?</h1>
        <p>It goes on the big screen when you win, so make it one the room will know.</p>
        <input className="p-input" autoFocus maxLength={20} value={name} placeholder="e.g. Auntie Sue" autoComplete="given-name"
          onChange={(e) => setName(e.target.value)} />
        {err && <div className="p-error">{err}</div>}
        <button className="p-btn p-btn-go" disabled={busy || name.trim().length < 2}>{busy ? 'Joining…' : "I'm in!"}</button>
      </form>
    </main>
  );
}

function Game({ code, view, setView, offset }: {
  code: string; view: PlayerView; setView: (v: PlayerView) => void; offset: { current: number };
}) {
  const { state, me } = view;
  const round = state.round;
  const won = me.wins.reduce((a, w) => a + w.amount, 0);

  // Vibrate when a round's cards arrive and when a bingo is called.
  const seen = useRef(`${state.phase}:${round?.id}`);
  useEffect(() => {
    const key = `${state.phase}:${round?.id}`;
    if (key === seen.current) return;
    seen.current = key;
    if (state.phase === 'bingo' || state.phase === 'intro') navigator.vibrate?.(state.phase === 'bingo' ? [120, 80, 120, 80, 300] : 200);
    if (state.phase === 'bingo') playFanfare();
  }, [state.phase, round?.id]);

  return (
    <main className="p-page">
      <header className="p-top">
        <Logo className="p-top-logo" />
        <div className="p-who">
          <strong>{me.name}</strong>
          <span>Ticket {me.ticketNo}{won > 0 ? ` · won ${money(won)}` : ''}</span>
        </div>
      </header>
      {state.phase === 'lobby' && <Lobby state={state} me={me} />}
      {state.phase === 'finale' && <Finale state={state} me={me} />}
      {round && state.phase === 'roundEnd' && <RoundEnd state={state} round={round} />}
      {round && (state.phase === 'intro' || state.phase === 'playing' || state.phase === 'bingo') && (
        me.card
          ? <CardScreen code={code} state={state} round={round} me={me} offset={offset}
              onMe={(m) => setView({ state, me: m })} />
          : <div className="p-card"><h1>Sit this one out</h1><p>Your ticket has no card for this round. Ask at the front.</p></div>
      )}
    </main>
  );
}

function Lobby({ state, me }: { state: PublicState; me: Me }) {
  return (
    <>
      <div className="p-card p-in">
        <span className="p-eyebrow">You're in</span>
        <h1>Hello, {me.name}!</h1>
        <p>Keep this page open. Your first card appears here the moment the bingo starts.</p>
        <p className="p-small">Lost the page? Scan your ticket again and you are straight back in.</p>
      </div>
      <div className="p-card">
        <span className="p-eyebrow">Tonight</span>
        <ol className="p-rounds">
          {state.rounds.map((r) => (
            <li key={r.id}><b>{r.order}</b><span>{r.name}</span><em>{TYPE_LABEL[r.type]}</em></li>
          ))}
        </ol>
        <p className="p-small">{state.players.joined} playing so far{state.pot.prizes > 0 ? ` · ${money(state.pot.prizes)} in prizes` : ''}</p>
      </div>
    </>
  );
}
const TYPE_LABEL = { music: 'Music bingo', classic: 'Classic bingo', speed: 'Speed bingo' } as const;
const NEED: Record<PrizeKind, string> = { line: 'a line', twoLines: 'two lines', house: 'a full house' };

function CardScreen({ code, state, round, me, offset, onMe }: {
  code: string; state: PublicState; round: PublicRound; me: Me; offset: { current: number }; onMe: (m: Me) => void;
}) {
  const now = useServerNow(offset, 500);
  const [marks, setMarks] = useState<number[]>(me.marks);
  const [busy, setBusy] = useState(false);
  const [oops, setOops] = useState<{ text: string; n: number } | null>(null);
  // The server's marks win when the round changes or the page reconnects; in between, ours are newer.
  const roundRef = useRef(round.id);
  useEffect(() => {
    if (roundRef.current !== round.id) { roundRef.current = round.id; setMarks(me.marks); }
  }, [round.id, me.marks]);

  const card = me.card!;
  const have = useMemo(() => new Set(marks), [marks]);
  const kind = round.claim?.kind ?? round.stage;
  const need = kind ? toGo(card, round.type, have, kind) : 99;
  // Finished lines light up only while a line prize is still to be won.
  const done = kind === 'house' ? [] : fullRows(card, round.type, have);
  const playing = state.phase === 'playing' || state.phase === 'bingo';
  const locked = me.lockedUntil > now;
  const iWon = !!round.claim?.winners.some((w) => w.ticketNo === me.ticketNo);
  const labels = useMemo(() => new Map((round.items ?? []).map((i) => [i.n, i])), [round.items]);
  const prize = round.prizes.find((p) => p.kind === kind);

  const dab = (n: number) => {
    if (!playing || !n) return;
    const on = !have.has(n);
    setMarks((m) => (on ? [...m, n] : m.filter((x) => x !== n)));
    if (on) { playPop(); navigator.vibrate?.(15); }
    // Saved so the card survives a refresh. A dab lost to patchy wifi is tried again a few times.
    const body = { roundId: round.id, n, on };
    const send = (left: number): void => {
      post<{ marks: number[] }>(code, 'dab', body).catch(() => { if (left > 0) setTimeout(() => send(left - 1), 1500); });
    };
    send(3);
  };
  const shout = async () => {
    setBusy(true);
    try {
      const r = await post<{ ok: boolean; reason?: string; me: Me }>(code, 'bingo', { roundId: round.id });
      onMe(r.me);
      if (!r.ok) { playBuzzer(); navigator.vibrate?.(400); setOops({ text: r.reason ?? 'Not yet!', n: Date.now() }); }
    } catch (e) { setOops({ text: (e as Error).message, n: Date.now() }); }
    finally { setBusy(false); }
  };

  return (
    <>
      <section className="p-round">
        <div>
          <span className="p-eyebrow">Round {round.order} · {TYPE_LABEL[round.type]}</span>
          <h2>{round.name}</h2>
        </div>
        {prize && kind && (
          <div className="p-prize">
            <span>Playing for</span>
            <strong>{PRIZE_LABEL[kind]}</strong>
            {prize.amount > 0 && <em>{money(prize.amount)}</em>}
          </div>
        )}
      </section>

      {state.phase === 'intro' && <div className="p-banner">Here's your card. Have a look while the caller explains.</div>}
      {state.phase === 'playing' && <NowCalling round={round} now={now} />}
      {state.phase === 'bingo' && round.claim && (
        <div className={`p-banner p-bingo ${iWon ? 'me' : ''}`}>
          {iWon
            ? <><strong>BINGO! You've won{round.claim.winners.length > 1 ? ' (with company)' : ''}!</strong>
                <span>{round.claim.winners.length > 1 ? 'Get up. It might be a dance-off.' : `${money(round.claim.amountEach)}${round.claim.bonus ? ` and ${round.claim.bonus}` : ''}. Stand up and wave!`}</span></>
            : <><strong>BINGO!</strong><span>{round.claim.winners.map((w) => w.name).join(' & ')} got {NEED[round.claim.kind]}.</span></>}
        </div>
      )}

      <div className={`p-grid p-grid-${round.type} ${playing ? '' : 'p-grid-wait'}`} style={{ '--cols': round.cols } as CSSProperties}>
        {card.map((n, i) => {
          const row = Math.floor(i / round.cols);
          const item = labels.get(n);
          return (
            <button key={i} className={`p-cell ${n ? '' : 'blank'} ${have.has(n) ? 'dabbed' : ''} ${done.includes(row) ? 'rowdone' : ''}`}
              disabled={!n || !playing} onClick={() => dab(n)} aria-pressed={have.has(n)}>
              {n ? (item ? <><b>{item.title}</b><i>{item.artist}</i></> : <b>{n}</b>) : null}
            </button>
          );
        })}
      </div>

      {oops && <div key={oops.n} className="p-oops-bar">{oops.text}</div>}
      {playing && kind && !iWon && (
        <div className="p-foot">
          <button className={`p-bingo-btn ${need === 0 && !locked ? 'ready' : ''}`} disabled={need !== 0 || busy || locked} onClick={shout}>
            {locked ? 'Wait…' : need === 0 ? (state.phase === 'bingo' ? 'BINGO! Me too!' : 'BINGO!') : `Dab ${need} more for ${NEED[kind]}`}
          </button>
        </div>
      )}
      {round.called.length > 0 && <Called round={round} />}
    </>
  );
}

function NowCalling({ round, now }: { round: PublicRound; now: number }) {
  const call = round.call;
  if (!call) return <div className="p-banner">Eyes down. First {round.type === 'music' ? 'song' : 'number'} coming up…</div>;
  if (round.type !== 'music') {
    return (
      <div className="p-call">
        <Ball n={call.n} size={72} />
        <div><span className="p-eyebrow">Call {call.seq}</span><strong>{call.nickname ?? `Number ${call.n}`}</strong>{call.shout && <em>Shout: {call.shout}</em>}</div>
      </div>
    );
  }
  const left = Math.max(0, Math.ceil((call.at + call.clipSec * 1000 - now) / 1000));
  return (
    <div className="p-call">
      <div className={`p-eq ${call.title ? '' : 'on'}`} aria-hidden><i /><i /><i /><i /><i /></div>
      <div>
        <span className="p-eyebrow">Song {call.seq}</span>
        {call.title ? <><strong>{call.title}</strong><em>{call.artist}</em></> : <><strong>Name that tune…</strong><em>{left > 0 ? `${left}s` : ''}</em></>}
      </div>
    </div>
  );
}

function Called({ round }: { round: PublicRound }) {
  const list = [...round.called].reverse();
  if (round.type === 'music') {
    const named = list.filter((c) => c.title);
    if (!named.length) return null;
    return (
      <details className="p-called">
        <summary>Songs so far ({named.length})</summary>
        <ol>{named.map((c) => <li key={c.seq}><b>{c.seq}</b> {c.title} <i>{c.artist}</i></li>)}</ol>
      </details>
    );
  }
  return (
    <div className="p-called p-called-balls">
      <span className="p-eyebrow">Called so far ({list.length})</span>
      <div>{list.slice(0, 40).map((c) => <Ball key={c.seq} n={c.n} size={36} />)}</div>
    </div>
  );
}

function RoundEnd({ state, round }: { state: PublicState; round: PublicRound }) {
  const next = state.rounds.find((r) => r.status === 'pending');
  return (
    <div className="p-card">
      <span className="p-eyebrow">Round {round.order} done</span>
      <h1>{round.name}</h1>
      <ul className="p-winners">
        {round.prizes.map((p) => (
          <li key={p.kind}><span>{PRIZE_LABEL[p.kind]}</span><strong>{p.winners.join(' & ') || '-'}</strong>{p.amountEach ? <em>{money(p.amountEach)}</em> : null}</li>
        ))}
      </ul>
      <p>{next ? `Next up: ${next.name}. A fresh card is on its way.` : 'That was the last round!'}</p>
    </div>
  );
}

function Finale({ state, me }: { state: PublicState; me: Me }) {
  const won = me.wins.reduce((a, w) => a + w.amount, 0);
  return (
    <div className="p-card p-in">
      <span className="p-eyebrow">That's all, folks</span>
      <h1>Merry Christmas, {me.name}!</h1>
      {me.wins.length > 0
        ? <p>You won {me.wins.map((w) => `${PRIZE_LABEL[w.kind].toLowerCase()} in ${w.round}`).join(', ')}{won > 0 ? `: ${money(won)} in all` : ''}. Collect it at the front.</p>
        : <p>No win this time, but the dancing was a triumph.</p>}
      <p className="p-small">Thanks for playing {state.night.title}.</p>
    </div>
  );
}
