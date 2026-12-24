import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { JUKE_LABEL, JUKE_MODES, type JukeMode, type JukeState } from '../../../shared/types.ts';
import '@fontsource/pacifico/latin-400.css';
import { api, apiBytes, setUnauthorizedHandler, token } from '../shared/api.ts';
import '../shared/base.css';
import { useFeed } from '../shared/live.ts';
import './jukebox.css';
import { youtube } from './youtube.ts';

document.documentElement.classList.add('ja');
/** The TV page: the front page on jukebox.<domain>, /jukebox anywhere else. */
const tvPage = location.pathname.startsWith('/jukebox') ? '/jukebox' : '/';
const code = (i: number) => `${String.fromCharCode(65 + (Math.floor(i / 10) % 26))}${(i % 10) + 1}`;
const BLURB: Record<JukeMode, string> = { dinner: 'Soft and low, for the table', party: 'Loud ones, for the evening' };

function App() {
  const [authed, setAuthed] = useState(!!token.get());
  useEffect(() => setUnauthorizedHandler(() => setAuthed(false)), []);
  return authed ? <Controls onLogout={() => { token.clear(); setAuthed(false); }} /> : <Login onDone={() => setAuthed(true)} />;
}

function Login({ onDone }: { onDone: () => void }) {
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  return (
    <form className="ja-login ja-card" onSubmit={async (e) => {
      e.preventDefault(); setErr('');
      try { token.set((await api<{ token: string }>('POST', '/auth/login', { password: pw })).token); onDone(); }
      catch (e2) { setErr((e2 as Error).message); }
    }}>
      <h2>The Fordyce Jukebox</h2>
      <p className="ja-help">Use the Bongo Bingo admin password.</p>
      <input type="password" autoFocus value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" placeholder="Password" />
      {err && <div className="ja-msg err">{err}</div>}
      <button className="ja-btn hot" disabled={!pw}>Log in</button>
    </form>
  );
}

/** The video ids in a YouTube playlist, read with YouTube's own player (no key needed). */
async function playlistIds(listId: string, holder: HTMLElement): Promise<string[]> {
  const YT = await youtube();
  const el = document.createElement('div');
  holder.appendChild(el);
  return new Promise((resolve) => {
    let done = false;
    const finish = (ids: string[]) => { if (done) return; done = true; clearInterval(poll); clearTimeout(giveUp); try { p.destroy(); } catch { /* gone */ } resolve(ids); };
    const p = new YT.Player(el, {
      width: 200, height: 120, playerVars: { listType: 'playlist', list: listId, autoplay: 0 },
      events: { onError: () => finish([]) },
    });
    const poll = setInterval(() => { try { const ids = p.getPlaylist(); if (ids?.length) finish(ids); } catch { /* not ready */ } }, 400);
    const giveUp = setTimeout(() => finish([]), 15_000);
  });
}

function Controls({ onLogout }: { onLogout: () => void }) {
  const { value: s } = useFeed<JukeState>('/api/jukebox/stream', '/api/jukebox/state', 'jukebox', (x) => x.serverTime);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [vol, setVol] = useState<number | null>(null);
  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true); setMsg(null);
    try { await fn(); if (ok) setMsg({ text: ok, ok: true }); }
    catch (e) { setMsg({ text: (e as Error).message, ok: false }); }
    finally { setBusy(false); }
  };
  const post = (path: string, body?: unknown) => run(() => api('POST', `/jukebox/${path}`, body ?? {}));
  if (!s) return <div className="ja-page">Loading…</div>;
  const list = s.lists[s.mode];
  const now = list.find((t) => t.id === s.nowId);
  const next = list.find((t) => t.id === s.nextId);

  return (
    <div className="ja-page">
      <header className="ja-head">
        <h1>The Fordyce Jukebox</h1>
        <div className="ja-row">
          <a className="ja-btn sm" href={tvPage} target="_blank" rel="noreferrer">Open the TV page</a>
          <button className="ja-btn sm" onClick={onLogout}>Log out</button>
        </div>
      </header>

      <section className="ja-card">
        <div className="ja-modes">
          {JUKE_MODES.map((m) => (
            <button key={m} className={`ja-btn big ${s.mode === m ? 'on' : ''}`} disabled={busy || s.mode === m} onClick={() => post('mode', { mode: m })}>
              {m === 'dinner' ? '🍽️' : '🪩'} {JUKE_LABEL[m]}<small>{BLURB[m]} · {s.lists[m].filter((t) => !t.bad).length} songs</small>
            </button>
          ))}
        </div>
      </section>

      <section className="ja-card">
        <div className="ja-now">
          <b>{s.playing ? 'Now playing' : 'Paused'}</b>
          <strong>{now ? now.title : 'Nothing yet'}</strong>
          <span>{now?.artist}{next ? ` · next: ${next.title}` : ''}</span>
        </div>
        <div className="ja-row">
          {s.playing
            ? <button className="ja-btn hot" disabled={busy} onClick={() => post('pause')}>⏸ Pause</button>
            : <button className="ja-btn hot" disabled={busy || !list.length} onClick={() => post('play')}>▶ Play</button>}
          <button className="ja-btn" disabled={busy || !now} onClick={() => post('skip')}>⏭ Skip</button>
          <button className={`ja-btn ${s.shuffle ? 'on' : ''}`} disabled={busy} onClick={() => post('shuffle', { on: !s.shuffle })}>🔀 Shuffle {s.shuffle ? 'on' : 'off'}</button>
          <label className="ja-vol">🔈
            <input type="range" min={0} max={100} value={vol ?? s.volume[s.mode]} onChange={(e) => setVol(Number(e.target.value))}
              onPointerUp={() => { if (vol !== null) void post('volume', { volume: vol }).then(() => setVol(null)); }}
              onKeyUp={() => { if (vol !== null) void post('volume', { volume: vol }).then(() => setVol(null)); }} />
            <span className="mono">{vol ?? s.volume[s.mode]}</span>
          </label>
        </div>
        {msg && <p className={`ja-msg ${msg.ok ? 'ok' : 'err'}`}>{msg.text}</p>}
        <div className="ja-row" style={{ marginTop: 12 }}>
          <button className={`ja-btn ${s.guests ? 'on' : ''}`} disabled={busy} onClick={() => post('guests', { on: !s.guests })}>📱 Phone requests {s.guests ? 'on' : 'off'}</button>
          <span className="ja-help" style={{ margin: 0 }}>{s.guests ? 'The TV shows a code to scan. Each phone can have three songs waiting.' : 'The code is hidden and phones cannot pick.'}</span>
        </div>
        {s.guests && (
          <div className="ja-row" style={{ marginTop: 8 }}>
            <button className={`ja-btn ${s.anySong ? 'on' : ''}`} disabled={busy} onClick={() => post('anysong', { on: !s.anySong })}>Any song from YouTube {s.anySong ? 'on' : 'off'}</button>
            <span className="ja-help" style={{ margin: 0 }}>{s.anySong ? 'Guests can search all of YouTube. Those songs play once and are not added to your list.' : 'Guests can only pick from this list.'}</span>
          </div>
        )}
        {s.queue.length > 0 && (
          <div className="ja-queue">
            {s.queue.map((id, i) => {
              const t = list.find((x) => x.id === id);
              return t && (
                <div key={id}>
                  <span>{i + 1}. <strong>{t.title}</strong> {id in s.by && <em>· {s.by[id] || 'a guest'}</em>}</span>
                  <button className="ja-btn sm" disabled={busy} onClick={() => post('unqueue', { id })}>✕</button>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <Songs s={s} busy={busy} post={post} run={run} />
      <Add s={s} />
      <Photos s={s} />
    </div>
  );
}

function Songs({ s, busy, post, run }: { s: JukeState; busy: boolean; post: (p: string, b?: unknown) => Promise<void>; run: (fn: () => Promise<unknown>, ok?: string) => Promise<void> }) {
  const [q, setQ] = useState('');
  const list = s.lists[s.mode];
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = list.map((t, i) => ({ t, i })).filter(({ t }) => words.every((w) => `${t.title} ${t.artist}`.toLowerCase().includes(w)));
  return (
    <section className="ja-card">
      <h2>{JUKE_LABEL[s.mode]} songs ({list.length})</h2>
      <input type="search" placeholder="Find a song or artist" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="ja-list">
        {shown.map(({ t, i }) => {
          const queued = s.queue.includes(t.id);
          return (
            <div key={t.id} className={`ja-song ${t.id === s.nowId ? 'now' : ''} ${t.bad ? 'bad' : ''}`}>
              <span className="c">{code(i)}</span>
              <span className="n">
                <strong>{t.title}
                  {t.id === s.nowId && <i className="ja-tag">now</i>}
                  {t.id === s.nextId && <i className="ja-tag">next</i>}
                  {queued && t.id !== s.nextId && <i className="ja-tag">queued</i>}
                  {t.bad && <i className="ja-tag bad">won't play</i>}
                </strong>
                <span>{t.artist}</span>
              </span>
              <span className="a">
                {!t.bad && <button className="ja-btn sm" disabled={busy || t.id === s.nowId} onClick={() => post('now', { id: t.id })}>Play now</button>}
                {!t.bad && (queued
                  ? <button className="ja-btn sm on" disabled={busy} onClick={() => post('unqueue', { id: t.id })}>Queued ✕</button>
                  : <button className="ja-btn sm" disabled={busy || t.id === s.nowId} onClick={() => post('queue', { id: t.id })}>Play next</button>)}
                {t.bad && <button className="ja-btn sm" disabled={busy} onClick={() => run(() => api('PUT', '/jukebox/track', { mode: s.mode, id: t.id, bad: false }))}>Try again</button>}
                <a className="ja-btn sm" href={`https://www.youtube.com/watch?v=${t.videoId}`} target="_blank" rel="noreferrer" title="Open on YouTube">↗</a>
                <button className="ja-btn sm" disabled={busy} title="Remove" onClick={() => { if (confirm(`Remove "${t.title}"?`)) void post('remove', { mode: s.mode, id: t.id }); }}>✕</button>
              </span>
            </div>
          );
        })}
        {!list.length && <p className="ja-help" style={{ marginTop: 12 }}>No songs in this list yet. Add some below.</p>}
      </div>
    </section>
  );
}

function Add({ s }: { s: JukeState }) {
  const [mode, setMode] = useState<JukeMode>(s.mode);
  const [links, setLinks] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const holder = useRef<HTMLDivElement>(null);
  useEffect(() => setMode(s.mode), [s.mode]);

  const add = async () => {
    setBusy(true); setMsg({ text: 'Looking them up on YouTube…', ok: true });
    try {
      const plain: string[] = [];
      const videoIds: string[] = [];
      for (const line of links.split(/\s+/).filter(Boolean)) {
        const list = /[?&]list=([\w-]+)/.exec(line)?.[1];
        // A link to one video inside a playlist adds just that video; a link to the playlist adds all of it.
        if (list && !/[?&]v=|youtu\.be\//.test(line)) {
          const ids = await playlistIds(list, holder.current!);
          if (!ids.length) throw new Error('Could not read that playlist. It must be Public or Unlisted on YouTube, not Private.');
          videoIds.push(...ids);
        } else plain.push(line);
      }
      const r = await api<{ added: number; already: number; problems: string[] }>('POST', '/jukebox/add', { mode, links: plain.join('\n'), videoIds });
      setMsg({
        text: [`Added ${r.added} song${r.added === 1 ? '' : 's'} to ${JUKE_LABEL[mode]}.`, r.already ? `${r.already} already there.` : '', ...r.problems].filter(Boolean).join('\n'),
        ok: r.added > 0 || !r.problems.length,
      });
      if (r.added) setLinks('');
    } catch (e) { setMsg({ text: (e as Error).message, ok: false }); }
    finally { setBusy(false); }
  };

  return (
    <section className="ja-card">
      <h2>Add your own from YouTube</h2>
      <p className="ja-help">Paste links to YouTube videos, one per line, or a link to a whole playlist (it must be Public or Unlisted). The names are filled in for you.</p>
      <div className="ja-row" style={{ marginBottom: 10 }}>
        {JUKE_MODES.map((m) => <button key={m} className={`ja-btn sm ${mode === m ? 'on' : ''}`} onClick={() => setMode(m)}>Add to {JUKE_LABEL[m]}</button>)}
      </div>
      <textarea rows={4} value={links} onChange={(e) => setLinks(e.target.value)} placeholder={'https://www.youtube.com/watch?v=…\nhttps://www.youtube.com/playlist?list=…'} />
      <div className="ja-row" style={{ marginTop: 10 }}>
        <button className="ja-btn hot" disabled={busy || !links.trim()} onClick={add}>{busy ? 'Adding…' : 'Add'}</button>
        <button className="ja-btn sm" disabled={busy} onClick={async () => {
          setBusy(true);
          try { await api('POST', '/jukebox/defaults', { mode }); setMsg({ text: `Starter songs are back in ${JUKE_LABEL[mode]}.`, ok: true }); }
          catch (e) { setMsg({ text: (e as Error).message, ok: false }); } finally { setBusy(false); }
        }}>Put the starter songs back</button>
      </div>
      {msg && <p className={`ja-msg ${msg.ok ? 'ok' : 'err'}`}>{msg.text}</p>}
      <div className="ja-hidden" ref={holder} />
    </section>
  );
}

function Photos({ s }: { s: JukeState }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const send = async (files: FileList | null) => {
    setBusy(true); setErr('');
    try { for (const f of Array.from(files ?? [])) await apiBytes('POST', '/jukebox/photo', f, f.type); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <section className="ja-card">
      <h2>Pictures</h2>
      <p className="ja-help">Shown on the jukebox's screen between songs, and softly behind the cabinet. JPEG, PNG or WebP, up to eight.</p>
      <div className="ja-photos">
        {s.photos.map((p) => (
          <figure key={p.id}>
            <img src={`/api/jukebox/photo/${p.id}`} alt="" />
            <button className="ja-btn sm" disabled={busy} onClick={() => api('POST', '/jukebox/photo/remove', { id: p.id }).catch((e) => setErr((e as Error).message))}>✕</button>
          </figure>
        ))}
      </div>
      <label className="ja-btn">{busy ? 'Sending…' : 'Add pictures'}
        <input type="file" accept="image/jpeg,image/png,image/webp" multiple hidden disabled={busy} onChange={(e) => { void send(e.target.files); e.target.value = ''; }} />
      </label>
      {err && <p className="ja-msg err">{err}</p>}
    </section>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
