import { useCallback, useEffect, useRef, useState } from 'react';
import type { Overview } from '../../../shared/types.ts';
import { api, setUnauthorizedHandler, token } from '../shared/api.ts';
import { useLiveState } from '../shared/live.ts';
import { Logo } from '../shared/Logo.tsx';
import { Host } from './Host.tsx';
import { Live } from './Live.tsx';
import { Rounds } from './Rounds.tsx';
import { Settings } from './Settings.tsx';
import { Songs } from './Songs.tsx';
import { Till } from './Till.tsx';
import { ToastHost, toast } from './toast.tsx';

type Tab = 'live' | 'till' | 'rounds' | 'songs' | 'host' | 'settings';
const TABS: Record<Tab, string> = { live: 'Live', till: 'Till', rounds: 'Rounds', songs: 'Songs', host: 'Host', settings: 'Settings' };

export function App() {
  const [authed, setAuthed] = useState(!!token.get());
  useEffect(() => setUnauthorizedHandler(() => setAuthed(false)), []);
  return (
    <>
      {authed ? <Shell onLogout={() => { token.clear(); setAuthed(false); }} /> : <Login onDone={() => setAuthed(true)} />}
      <ToastHost />
    </>
  );
}

function Login({ onDone }: { onDone: () => void }) {
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  return (
    <main className="login">
      <Logo className="login-logo" />
      <form className="login-card" onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true); setErr('');
        try {
          const r = await api<{ token: string }>('POST', '/auth/login', { password: pw });
          token.set(r.token); onDone();
        } catch (e2) { setErr((e2 as Error).message); } finally { setBusy(false); }
      }}>
        <label className="field">
          <span>Admin password</span>
          <input type="password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" />
        </label>
        {err && <div className="form-error">{err}</div>}
        <button className="btn btn-hot btn-lg" disabled={busy || !pw}>{busy ? 'Checking…' : 'Log in'}</button>
      </form>
    </main>
  );
}

function Shell({ onLogout }: { onLogout: () => void }) {
  const [tab, setTab] = useState<Tab>(() => { const h = location.hash.slice(1) as Tab; return h in TABS ? h : 'live'; });
  const [ov, setOv] = useState<Overview | null>(null);
  const { state } = useLiveState();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const refresh = useCallback(async () => {
    try { setOv(await api<Overview>('GET', '/admin/overview')); } catch (e) { toast((e as Error).message); }
  }, []);
  // Refetch whenever the live state changes (names joining, calls, bingo...).
  useEffect(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(refresh, 120);
  }, [state, refresh]);
  useEffect(() => { location.hash = tab; }, [tab]);

  return (
    <div className="shell">
      <header className="topbar">
        <a href="/" className="topbar-logo"><Logo /></a>
        <nav className="tabs">
          {(Object.keys(TABS) as Tab[]).map((t) => (
            <button key={t} className={`tab ${tab === t ? 'on' : ''}`} onClick={() => setTab(t)}>{TABS[t]}</button>
          ))}
        </nav>
        <div className="topbar-right">
          <a className="btn btn-ghost" href="/display" target="_blank" rel="noreferrer">Open TV ↗</a>
          <button className="btn btn-ghost" onClick={onLogout}>Log out</button>
        </div>
      </header>
      <main className="content">
        {!ov ? <div className="empty">Loading…</div>
          : tab === 'live' ? <Live ov={ov} refresh={refresh} go={(t) => setTab(t as Tab)} />
          : tab === 'till' ? <Till ov={ov} refresh={refresh} />
          : tab === 'rounds' ? <Rounds ov={ov} refresh={refresh} />
          : tab === 'songs' ? <Songs ov={ov} refresh={refresh} />
          : tab === 'host' ? <Host />
          : <Settings ov={ov} refresh={refresh} />}
      </main>
    </div>
  );
}
