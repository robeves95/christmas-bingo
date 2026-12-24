import '@fontsource/pacifico/latin-400.css';
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { JUKE_LABEL, type JukeState } from '../../../shared/types.ts';
import '../shared/base.css';
import { useFeed } from '../shared/live.ts';
import './jukebox.css';

document.documentElement.classList.add('ja');

/** Something to tell this phone from the others (so nobody fills the jukebox by themselves). */
function phoneId(): string {
  let id = localStorage.getItem('jb.phone');
  if (!id) { id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`; localStorage.setItem('jb.phone', id); }
  return id;
}
const nth = (n: number) => (n === 1 ? 'next' : n === 2 ? '2nd in line' : n === 3 ? '3rd in line' : `${n}th in line`);

function Pick() {
  const { value: s } = useFeed<JukeState>('/api/jukebox/stream', '/api/jukebox/state', 'jukebox', (x) => x.serverTime);
  const [name, setName] = useState(localStorage.getItem('jb.name') ?? '');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState('');
  const [toast, setToast] = useState<{ text: string; ok: boolean } | null>(null);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 4000); return () => clearTimeout(t); }, [toast]);

  if (!s) return <div className="jp-page"><p className="jp-note">Loading the jukebox…</p></div>;
  const list = s.lists[s.mode].filter((t) => !t.bad);
  const now = list.find((t) => t.id === s.nowId);
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = list.filter((t) => words.every((w) => `${t.title} ${t.artist}`.toLowerCase().includes(w)))
    .sort((a, b) => a.artist.localeCompare(b.artist) || a.title.localeCompare(b.title));

  const pick = async (id: string, title: string) => {
    setBusy(id);
    localStorage.setItem('jb.name', name.trim());
    try {
      const res = await fetch('/api/jukebox/request', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, name: name.trim(), phone: phoneId() }),
      });
      const d = await res.json().catch(() => ({})) as { place?: number; error?: string };
      if (!res.ok) throw new Error(d.error ?? 'That did not work. Try again.');
      setToast({ text: d.place ? `"${title}" is ${nth(d.place)}!` : `"${title}" is starting now!`, ok: true });
    } catch (e) { setToast({ text: (e as Error).message, ok: false }); }
    finally { setBusy(''); }
  };

  return (
    <div className="jp-page">
      <header className="jp-top">
        <h1><small>The</small> Fordyce Jukebox</h1>
        <div className="jp-now"><b>{s.playing && now ? 'Now' : JUKE_LABEL[s.mode]}</b><span>{s.playing && now ? `${now.title} · ${now.artist}` : 'Pick a song to get it going'}</span></div>
        <div className="jp-fields">
          <input value={name} maxLength={20} placeholder="Your name" autoComplete="given-name" onChange={(e) => setName(e.target.value)} />
          <input type="search" value={q} placeholder="Find a song or artist" onChange={(e) => setQ(e.target.value)} />
        </div>
      </header>
      {!s.guests && <p className="jp-note">The jukebox is not taking requests right now.</p>}
      {s.guests && shown.map((t) => {
        const place = s.queue.indexOf(t.id) + 1;
        const playing = t.id === s.nowId;
        return (
          <div key={t.id} className="jp-song">
            <span className="n"><strong>{t.title}</strong><span>{t.artist}</span></span>
            <button className={`jp-pick ${place ? 'q' : ''}`} disabled={!!busy || playing || !!place} onClick={() => pick(t.id, t.title)}>
              {playing ? 'Playing' : place ? nth(place) : busy === t.id ? '…' : 'Pick'}
            </button>
          </div>
        );
      })}
      {s.guests && !shown.length && <p className="jp-note">{list.length ? 'Nothing matches that. Try fewer letters.' : 'No songs on the jukebox yet.'}</p>}
      {toast && <div className={`jp-toast ${toast.ok ? '' : 'err'}`}>{toast.text}</div>}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Pick />);
