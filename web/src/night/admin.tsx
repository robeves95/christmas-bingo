import { type ReactNode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { NightApp, NightCheck, NightItem, NightState } from '../../../shared/types.ts';
import { api, setUnauthorizedHandler, token } from '../shared/api.ts';
import '../shared/base.css';
import { useFeed } from '../shared/live.ts';
import './night.css';

document.documentElement.classList.add('na');
/** The main screen: the front page on night.<domain>, /night anywhere else. */
const tvPage = location.pathname.startsWith('/night') ? '/night' : '/';

function App() {
  const [authed, setAuthed] = useState(!!token.get());
  useEffect(() => setUnauthorizedHandler(() => setAuthed(false)), []);
  return authed ? <Shell onLogout={() => { token.clear(); setAuthed(false); }} /> : <Login onDone={() => setAuthed(true)} />;
}

function Login({ onDone }: { onDone: () => void }) {
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  return (
    <form className="na-login na-card" onSubmit={async (e) => {
      e.preventDefault(); setErr('');
      try { token.set((await api<{ token: string }>('POST', '/auth/login', { password: pw })).token); onDone(); }
      catch (e2) { setErr((e2 as Error).message); }
    }}>
      <h2>🎄 Christmas Night host</h2>
      <p className="na-help">Use the Bongo Bingo admin password.</p>
      <label className="na-field">Password<input type="password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" /></label>
      {err && <div className="na-msg err">{err}</div>}
      <button className="na-btn hot" disabled={!pw}>Log in</button>
    </form>
  );
}

function Shell({ onLogout }: { onLogout: () => void }) {
  const { value: night } = useFeed<NightState>('/api/night/stream', '/api/night/state', 'night', (s) => s.serverTime);
  const [tab, setTab] = useState('tonight');
  // A game's admin loads the first time its tab is opened, then stays loaded so nothing typed there is lost.
  const [opened, setOpened] = useState<string[]>([]);
  const open = (key: string) => { setTab(key); if (key !== 'tonight') setOpened((o) => (o.includes(key) ? o : [...o, key])); };
  if (!night) return <div className="na-tonight">Loading…</div>;
  return (
    <div className="na-shell">
      <nav className="na-bar">
        <span className="na-brand">🎄 Host</span>
        <button className={`na-tab ${tab === 'tonight' ? 'on' : ''}`} onClick={() => open('tonight')}>Tonight</button>
        {night.apps.filter((a) => a.admin).map((a) => (
          <button key={a.key} className={`na-tab ${tab === a.key ? 'on' : ''}`} onClick={() => open(a.key)}>
            {a.emoji} {a.name}{night.showing === a.key && <span className="live">on TV</span>}
          </button>
        ))}
        <span className="na-spacer" />
        <button className="na-tab" onClick={onLogout}>Log out</button>
      </nav>
      <div className="na-body">
        <div className="na-pane" hidden={tab !== 'tonight'}><Tonight night={night} openTab={open} /></div>
        {night.apps.filter((a) => opened.includes(a.key)).map((a) => (
          <div key={a.key} className="na-pane" hidden={tab !== a.key}>
            <iframe src={a.admin} title={`${a.name} admin`} allow="usb; serial; autoplay; clipboard-write; fullscreen" />
          </div>
        ))}
      </div>
    </div>
  );
}

function Tonight({ night, openTab }: { night: NightState; openTab: (key: string) => void }) {
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true); setMsg(null);
    try { await fn(); if (ok) setMsg({ text: ok, ok: true }); }
    catch (e) { setMsg({ text: (e as Error).message, ok: false }); }
    finally { setBusy(false); }
  };
  const show = (showing: string, itemId?: string) => run(() => api('POST', '/night/show', { showing, itemId }));
  const at = night.schedule.findIndex((i) => i.id === night.currentItem);
  const next = night.schedule[at + 1] ?? null;
  const onTv = night.apps.find((a) => a.key === night.showing);

  return (
    <div className="na-tonight">
      <section className="na-card na-now">
        <strong>{onTv ? `${onTv.emoji} ${onTv.name} is on the TV` : '🎄 The schedule is on the TV'}</strong>
        <span>The main screen is <a href={tvPage} target="_blank" rel="noreferrer" style={{ color: '#FFC83D' }}>{location.host}{tvPage === '/' ? '' : tvPage}</a>: open it once on the TV, full screen, and click it.</span>
      </section>

      <section className="na-card">
        <h2>Switch the TV</h2>
        <p className="na-help">The curtains close, the game is named, and they open on it. Takes about four seconds.</p>
        <div className="na-switch">
          <button className={`na-btn big ${night.showing === 'home' ? 'on' : ''}`} disabled={busy || night.showing === 'home'} onClick={() => show('home')}>
            <span className="e">🎄</span>Schedule
          </button>
          {night.apps.map((a) => (
            <button key={a.key} className={`na-btn big ${night.showing === a.key ? 'on' : ''}`} disabled={busy || night.showing === a.key} onClick={() => show(a.key)}>
              <span className="e">{a.emoji}</span>{a.name}
            </button>
          ))}
        </div>
        {next && (
          <div className="na-foot">
            <button className="na-btn hot" disabled={busy} onClick={() => (next.app ? show(next.app, next.id) : run(() => api('POST', '/night/progress', { itemId: next.id })))}>
              ▶ Next on the schedule: {next.title}
            </button>
            {next.app && night.apps.find((a) => a.key === next.app)?.admin && (
              <button className="na-btn" onClick={() => openTab(next.app!)}>Open its admin</button>
            )}
          </div>
        )}
        {msg && <p className={`na-msg ${msg.ok ? 'ok' : 'err'}`}>{msg.text}</p>}
      </section>

      <Check />
      <Schedule night={night} at={at} busy={busy} run={run} show={show} />
      <Setup night={night} busy={busy} run={run} />
    </div>
  );
}

/** The look round before everyone sits down: is each game up, and does Bingo have all its sound? */
function Check() {
  const [found, setFound] = useState<NightCheck | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const look = async () => {
    setBusy(true); setErr('');
    try { setFound(await api<NightCheck>('GET', '/night/check')); }
    catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };
  const bad = found ? found.apps.filter((a) => !a.ok).length + (found.songs.error || found.songs.missing.length ? 1 : 0) + (found.calls.error || found.calls.missing.length ? 1 : 0) : 0;
  return (
    <section className="na-card">
      <h2>Before the show</h2>
      <p className="na-help">Opens every game and looks for missing Bingo songs and number calls. It changes nothing, so press it whenever you like.</p>
      {found && (
        <ul className="na-checks" aria-busy={busy}>
          {found.apps.map((a) => (
            <Line key={a.key} ok={a.ok} title={`${a.emoji} ${a.name}`}>
              {a.ok ? `Up. It answered in ${(a.ms / 1000).toFixed(1)} seconds.` : `${a.error} Check its address in Set-up below.`}
            </Line>
          ))}
          <Line ok={!found.songs.error && !found.songs.missing.length} title="🎵 Bingo songs">
            {found.songs.error ? 'The song files could not be looked up. Try again in a moment.'
              : !found.songs.needed ? 'No music rounds are left tonight.'
              : !found.songs.missing.length ? `All ${found.songs.needed} have their music.`
              : <>{found.songs.missing.length} of {found.songs.needed} have no music and will be called in silence. Add them on Bingo's Songs tab.<Names list={found.songs.missing} /></>}
          </Line>
          <Line ok={!found.calls.error && !found.calls.missing.length} title="🎙️ Bingo number calls">
            {!found.calls.needed ? 'No number rounds are left tonight.'
              : !found.calls.hostOn ? 'The Virtual Host is off, so the TV\u2019s own voice reads the numbers.'
              : found.calls.error ? 'The recordings could not be looked up. Try again in a moment.'
              : !found.calls.missing.length ? `The host has recorded all ${found.calls.needed}.`
              : <>The host has no recording for {found.calls.missing.length} of {found.calls.needed}, so the TV's own voice reads those. To fix it, press Make all audio on Bingo's Host tab.<Names list={found.calls.missing.map(String)} /></>}
          </Line>
        </ul>
      )}
      <div className="na-foot">
        <button className="na-btn" disabled={busy} onClick={look}>{busy ? 'Checking…' : found ? 'Check again' : 'Check everything'}</button>
        {err ? <span className="na-msg err">{err}</span>
          : found && !busy && <span className={`na-msg ${bad ? 'err' : 'ok'}`}>{bad ? `${bad} ${bad === 1 ? 'thing needs' : 'things need'} a look` : 'All ready'}, checked at {new Date(found.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</span>}
      </div>
    </section>
  );
}
function Line({ ok, title, children }: { ok: boolean; title: string; children: ReactNode }) {
  return <li className={ok ? 'ok' : 'bad'}><b aria-label={ok ? 'Ready' : 'Needs a look'}>{ok ? '✓' : '!'}</b><strong>{title}</strong><div>{children}</div></li>;
}
function Names({ list }: { list: string[] }) {
  return <details><summary>Which ones?</summary>{list.join(', ')}</details>;
}

type Run = (fn: () => Promise<unknown>, ok?: string) => Promise<void>;

function Schedule({ night, at, busy, run, show }: { night: NightState; at: number; busy: boolean; run: Run; show: (s: string, id?: string) => Promise<void> }) {
  const [rows, setRows] = useState<NightItem[]>(night.schedule);
  const saved = JSON.stringify(night.schedule);
  const dirty = JSON.stringify(rows) !== saved;
  // Follow the server unless there are edits waiting to be saved.
  const [base, setBase] = useState(saved);
  useEffect(() => { if (saved !== base) { if (JSON.stringify(rows) === base) setRows(night.schedule); setBase(saved); } }, [saved]);
  const set = (i: number, patch: Partial<NightItem>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const move = (i: number, d: number) => setRows((r) => { const c = [...r]; const [x] = c.splice(i, 1); c.splice(i + d, 0, x); return c; });

  return (
    <section className="na-card">
      <h2>Schedule</h2>
      <p className="na-help">This is what the TV shows between games. "Show" puts that line's game on the TV and ticks off everything before it.</p>
      <div className="na-rows">
        {rows.map((r, i) => {
          const live = night.schedule.findIndex((x) => x.id === r.id);
          return (
            <div key={r.id} className={`na-row ${live >= 0 && live < at ? 'done' : ''} ${live === at && at >= 0 ? 'cur' : ''}`}>
              <input value={r.time} placeholder="Time" onChange={(e) => set(i, { time: e.target.value })} />
              <input value={r.title} placeholder="What's on" onChange={(e) => set(i, { title: e.target.value })} />
              <select value={r.app ?? ''} onChange={(e) => set(i, { app: e.target.value || null })}>
                <option value="">No game (a break)</option>
                {night.apps.map((a) => <option key={a.key} value={a.key}>{a.emoji} {a.name}</option>)}
              </select>
              <input value={r.note} placeholder="A line underneath (optional)" onChange={(e) => set(i, { note: e.target.value })} />
              <div className="acts">
                <button className="na-btn sm" disabled={i === 0} onClick={() => move(i, -1)} title="Move up">↑</button>
                <button className="na-btn sm" disabled={i === rows.length - 1} onClick={() => move(i, 1)} title="Move down">↓</button>
                <button className="na-btn sm" onClick={() => setRows((x) => x.filter((_, j) => j !== i))} title="Remove">✕</button>
                {r.app && live >= 0 && !dirty && <button className="na-btn sm on" disabled={busy} onClick={() => show(r.app!, r.id)}>Show</button>}
              </div>
            </div>
          );
        })}
      </div>
      <div className="na-foot">
        <button className="na-btn" onClick={() => setRows((r) => [...r, { id: `n${Date.now().toString(36)}`, time: '', title: '', note: '', app: null }])}>+ Add a line</button>
        <button className="na-btn hot" disabled={busy || !dirty} onClick={() => run(() => api('PUT', '/night', { schedule: rows }), 'Schedule saved')}>Save schedule</button>
        {dirty && <button className="na-btn" onClick={() => setRows(night.schedule)}>Undo changes</button>}
        <button className="na-btn" disabled={busy || night.currentItem === null} onClick={() => run(() => api('POST', '/night/progress', { itemId: null }), 'Ticks cleared')}>Clear the ticks</button>
      </div>
    </section>
  );
}

function Setup({ night, busy, run }: { night: NightState; busy: boolean; run: Run }) {
  const [title, setTitle] = useState(night.title);
  const [subtitle, setSubtitle] = useState(night.subtitle);
  const [apps, setApps] = useState<NightApp[]>(night.apps);
  const set = (i: number, patch: Partial<NightApp>) => setApps((a) => a.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  return (
    <details className="na-card">
      <summary><strong>Set-up: title and where each game lives</strong></summary>
      <div style={{ marginTop: 12 }}>
        <label className="na-field">Title on the TV<input value={title} onChange={(e) => setTitle(e.target.value)} /></label>
        <label className="na-field">Line underneath<input value={subtitle} onChange={(e) => setSubtitle(e.target.value)} /></label>
        <div className="na-apps">
          <b>Icon</b><b>Name</b><b>TV address</b><b>Admin address</b>
          {apps.map((a, i) => [
            <input key={`${a.key}e`} value={a.emoji} onChange={(e) => set(i, { emoji: e.target.value })} />,
            <input key={`${a.key}n`} value={a.name} onChange={(e) => set(i, { name: e.target.value })} />,
            <input key={`${a.key}d`} value={a.display} onChange={(e) => set(i, { display: e.target.value })} />,
            <input key={`${a.key}a`} value={a.admin} onChange={(e) => set(i, { admin: e.target.value })} />,
          ])}
        </div>
        <div className="na-foot">
          <button className="na-btn hot" disabled={busy} onClick={() => run(() => api('PUT', '/night', { title, subtitle, apps }), 'Saved')}>Save set-up</button>
        </div>
      </div>
    </details>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
