import { type FormEvent, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { JUKE_LABEL, JUKE_PER_PHONE, type JukeFound, type JukeState, type JukeTrack } from '../../../shared/types.ts';
import '../shared/base.css';
import { useFeed } from '../shared/live.ts';
import './pick.css';

/** Something to tell this phone from the others (so nobody fills the jukebox by themselves). */
function phoneId(): string {
  let id = localStorage.getItem('jb.phone');
  if (!id) { id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`; localStorage.setItem('jb.phone', id); }
  return id;
}
const stored = (key: string): string[] => { try { return JSON.parse(localStorage.getItem(key) ?? '[]') as string[]; } catch { return []; } };
const place = (n: number) => (n === 1 ? 'Up next' : `${n}${n === 2 ? 'nd' : n === 3 ? 'rd' : 'th'} in line`);

const Icon = ({ d, size = 20 }: { d: string; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={d} /></svg>
);
const I = {
  search: 'M11 4a7 7 0 1 0 0 14a7 7 0 0 0 0-14zM20 20l-4-4',
  close: 'M6 6l12 12M18 6L6 18',
  person: 'M12 12a4 4 0 1 0 0-8a4 4 0 0 0 0 8zM4.5 20a7.5 7.5 0 0 1 15 0',
  tick: 'M5 12.5l4.5 4.5L19 7.5',
  alert: 'M12 8v5M12 16.5v.5M12 3l9.5 17h-19z',
};

const Brand = () => <h1 className="pk-brand"><span>The</span>Fordyce Jukebox</h1>;

/** Nobody picks without a name: it is shown on the TV beside their song. */
function Gate({ onName }: { onName: (name: string) => void }) {
  const [v, setV] = useState('');
  const go = (e: FormEvent) => { e.preventDefault(); if (v.trim()) onName(v.trim()); };
  return (
    <main className="pk pk-gate">
      <div><Brand /><p>Pick any song you like and it plays on the big screen.</p></div>
      <form className="pk-form" onSubmit={go}>
        <label htmlFor="pk-name">Your name</label>
        <input id="pk-name" className="pk-input" value={v} maxLength={20} autoFocus autoComplete="given-name" autoCapitalize="words" enterKeyHint="go" onChange={(e) => setV(e.target.value)} />
        <small>It shows on the TV next to your pick.</small>
        <button className="pk-go" disabled={!v.trim()}>Start picking</button>
      </form>
    </main>
  );
}

type Find = { state: 'idle' | 'loading' | 'done' | 'error'; q: string; songs: JukeFound[]; error?: string };

function Pick() {
  const { value: s } = useFeed<JukeState>('/api/jukebox/stream', '/api/jukebox/state', 'jukebox', (x) => x.serverTime);
  const [name, setName] = useState((localStorage.getItem('jb.name') ?? '').trim());
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState('');
  const [mine, setMine] = useState<string[]>(() => stored('jb.mine'));
  const [fresh, setFresh] = useState('');
  const [toast, setToast] = useState<{ text: string; ok: boolean } | null>(null);
  const [find, setFind] = useState<Find>({ state: 'idle', q: '', songs: [] });
  const [again, setAgain] = useState(0);
  const box = useRef<HTMLInputElement>(null);

  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 4500); return () => clearTimeout(t); }, [toast]);

  // Search YouTube a moment after the typing stops.
  const term = q.replace(/\s+/g, ' ').trim();
  const open = !!s?.guests && !!s?.anySong;
  useEffect(() => {
    if (!open || term.length < 2) { setFind({ state: 'idle', q: '', songs: [] }); return; }
    const stop = new AbortController();
    setFind((f) => ({ ...f, state: 'loading' }));
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/jukebox/search?q=${encodeURIComponent(term)}`, { signal: stop.signal });
        const d = await res.json().catch(() => ({})) as { songs?: JukeFound[]; error?: string };
        if (!res.ok) throw new Error(d.error ?? 'The search did not work.');
        setFind({ state: 'done', q: term, songs: d.songs ?? [] });
      } catch (e) {
        if (!stop.signal.aborted) setFind({ state: 'error', q: term, songs: [], error: (e as Error).message || 'The search did not work.' });
      }
    }, 450);
    return () => { clearTimeout(t); stop.abort(); };
  }, [term, open, again]);

  const rename = (n: string) => { localStorage.setItem('jb.name', n); setName(n); };
  if (!name) return <Gate onName={rename} />;
  if (!s) return <main className="pk"><div className="pk-head"><Brand /></div><p className="pk-msg">Finding the jukebox…</p></main>;

  const all = s.lists[s.mode].filter((t) => !t.bad);
  const now = all.find((t) => t.id === s.nowId);
  const line = s.queue.map((id) => all.find((t) => t.id === id)).filter((t): t is JukeTrack => !!t);
  const waiting = mine.filter((id) => s.queue.includes(id)).length;
  const left = Math.max(0, JUKE_PER_PHONE - waiting);
  const words = term.toLowerCase().split(' ').filter(Boolean);
  const onList = all.filter((t) => !t.guest && words.every((w) => `${t.title} ${t.artist}`.toLowerCase().includes(w)))
    .sort((a, b) => a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title));
  const listed = new Set(all.filter((t) => !t.guest).map((t) => t.videoId));
  const fromYouTube = find.songs.filter((f) => !listed.has(f.videoId));

  const pick = async (key: string, title: string, body: { id: string } | { videoId: string }) => {
    setBusy(key);
    try {
      const res = await fetch('/api/jukebox/request', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, name, phone: phoneId() }),
      });
      const d = await res.json().catch(() => ({})) as { place?: number; error?: string };
      if (!res.ok) throw new Error(d.error ?? 'That did not work. Try again.');
      const id = 'id' in body ? body.id : `${s.mode[0]}-${body.videoId}`;
      const next = [...mine.filter((m) => s.queue.includes(m)), id];
      localStorage.setItem('jb.mine', JSON.stringify(next));
      setMine(next); setFresh(id);
      setToast({ text: d.place ? `${title}: ${place(d.place).toLowerCase()}.` : `${title} is starting now.`, ok: true });
    } catch (e) { setToast({ text: (e as Error).message, ok: false }); }
    finally { setBusy(''); }
  };

  /** One song with its button, whatever list it came from. */
  const row = (key: string, title: string, sub: string, track: JukeTrack | undefined, body: { id: string } | { videoId: string }) => {
    const at = track ? s.queue.indexOf(track.id) + 1 : 0;
    const playing = !!track && track.id === s.nowId;
    return (
      <li key={key} className="pk-song">
        <div className="t"><strong>{title}</strong><span>{sub}</span></div>
        {playing ? <button className="pk-btn on" disabled>Playing</button>
          : at ? <button className="pk-btn wait" disabled>{place(at)}</button>
            : <button className="pk-btn" disabled={!!busy || !left} aria-label={`Pick ${title}`} onClick={() => pick(key, title, body)}>{busy === key ? 'Adding' : 'Pick'}</button>}
      </li>
    );
  };

  return (
    <main className="pk">
      <header className="pk-head">
        <Brand />
        <button className="pk-who" onClick={() => rename('')} aria-label={`Picking as ${name}. Change name`}><Icon d={I.person} size={18} /><span>{name}</span></button>
      </header>

      <section className={`pk-now ${s.playing && now ? 'live' : ''}`} aria-label="Now playing">
        <div className="eq" aria-hidden><i /><i /><i /></div>
        <b>{s.playing && now ? (s.nowBy ? `Now playing · ${s.nowBy}'s pick` : 'Now playing') : now ? 'Paused' : JUKE_LABEL[s.mode]}</b>
        <p>{now ? <>{now.title} <span>{now.artist}</span></> : 'Nothing yet. Pick the first song.'}</p>
      </section>

      {!s.guests ? <p className="pk-msg" style={{ marginTop: 24 }}>The jukebox is not taking picks right now. Check back in a bit.</p> : (
        <>
          <h2 className="pk-h">Coming up {line.length > 0 && <small>{line.length} waiting</small>}</h2>
          {line.length ? (
            <ol className="pk-line">
              {line.slice(0, 6).map((t, i) => (
                <li key={t.id} className={`pk-strip ${mine.includes(t.id) ? 'mine' : ''} ${fresh === t.id ? 'new' : ''}`}>
                  <span className="n">{i + 1}</span>
                  <span className="t"><strong>{t.title}</strong><span>{t.artist}</span></span>
                  <span className="by">{mine.includes(t.id) ? 'Yours' : t.id in s.by ? s.by[t.id] || 'A guest' : 'The host'}</span>
                </li>
              ))}
            </ol>
          ) : <p className="pk-none">No picks waiting. Yours would be up next.</p>}
          {line.length > 6 && <p className="pk-left">and {line.length - 6} more after those.</p>}

          <div className="pk-search">
            <div className="pk-field" role="search">
              <Icon d={I.search} />
              <label className="sr" htmlFor="pk-q">{s.anySong ? 'Search any song or artist' : 'Search the jukebox list'}</label>
              <input id="pk-q" ref={box} className="pk-input" type="search" value={q} enterKeyHint="search" autoComplete="off" autoCorrect="off"
                placeholder={s.anySong ? 'Search any song or artist' : 'Search the jukebox list'} onChange={(e) => setQ(e.target.value)} />
              {q && <button className="pk-clear" aria-label="Clear search" onClick={() => { setQ(''); box.current?.focus(); }}><Icon d={I.close} /></button>}
            </div>
            <p className={`pk-left ${left ? '' : 'full'}`} aria-live="polite">
              {left === JUKE_PER_PHONE ? `You can have ${JUKE_PER_PHONE} songs waiting at a time.`
                : left ? `You can pick ${left} more.` : `You have ${JUKE_PER_PHONE} waiting. Pick again when one has played.`}
            </p>
          </div>

          {(!term || onList.length > 0) && (
            <>
              <h2 className="pk-h">{term ? 'On the jukebox' : `${JUKE_LABEL[s.mode]} favourites`} <small>{onList.length} {onList.length === 1 ? 'song' : 'songs'}</small></h2>
              <ul className="pk-songs">{onList.map((t) => row(t.id, t.title, t.artist, t, { id: t.id }))}</ul>
            </>
          )}
          {!term && !onList.length && <p className="pk-msg">{s.anySong ? 'Search for a song to get the jukebox going.' : 'No songs on the jukebox yet.'}</p>}

          {term && !s.anySong && !onList.length && <p className="pk-msg">Nothing on the list matches “{term}”. Try fewer letters.</p>}
          {term.length >= 2 && s.anySong && (
            <>
              <h2 className="pk-h">More from YouTube</h2>
              {find.state === 'loading' && <div aria-label="Searching" role="status">{[72, 58, 66, 50].map((w) => <div key={w} className="pk-skel"><i style={{ width: `${w}%` }} /><i /></div>)}</div>}
              {find.state === 'error' && <p className="pk-msg" role="alert">{find.error}<button onClick={() => setAgain((n) => n + 1)}>Try again</button></p>}
              {find.state === 'done' && !fromYouTube.length && <p className="pk-msg">Nothing {onList.length ? 'else ' : ''}found for “{find.q}”. Try the song title with the artist.</p>}
              {find.state === 'done' && fromYouTube.length > 0 && (
                <ul className="pk-songs">
                  {fromYouTube.map((f) => row(`yt-${f.videoId}`, f.title, f.artist ? `${f.artist} · ${f.length}` : f.length, all.find((t) => t.videoId === f.videoId), { videoId: f.videoId }))}
                </ul>
              )}
            </>
          )}
          {term.length === 1 && s.anySong && !onList.length && <p className="pk-msg">Keep typing to search YouTube.</p>}
        </>
      )}

      {toast && <div className={`pk-toast ${toast.ok ? '' : 'err'}`} role={toast.ok ? 'status' : 'alert'}><Icon d={toast.ok ? I.tick : I.alert} size={22} /><span>{toast.text}</span></div>}
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<Pick />);
