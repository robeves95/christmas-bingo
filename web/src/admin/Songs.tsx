import { useEffect, useRef, useState } from 'react';
import type { AdminSong, Overview } from '../../../shared/types.ts';
import { api, apiBytes } from '../shared/api.ts';
import { toast } from './toast.tsx';

const norm = (s: string) => s.toLowerCase().replace(/\.[a-z0-9]{2,4}$/, '').replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
  .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();

/** Which song is this file? An exact file name wins; otherwise the longest title found in the name. */
export function matchSong(fileName: string, songs: AdminSong[]): AdminSong | null {
  const exact = songs.find((s) => s.fileName.toLowerCase() === fileName.toLowerCase());
  if (exact) return exact;
  const n = ` ${norm(fileName)} `;
  let best: AdminSong | null = null;
  let score = 0;
  for (const s of songs) {
    const title = norm(s.title);
    if (!title || !n.includes(` ${title} `)) continue;
    const artist = norm(s.artist).split(' ')[0];
    const sc = title.length + (artist && n.includes(` ${artist}`) ? 100 : 0);
    if (sc > score) { best = s; score = sc; }
  }
  return best;
}

const player = new Audio();
let stopTimer: ReturnType<typeof setTimeout> | undefined;

export function Songs({ ov, refresh }: { ov: Overview; refresh: () => Promise<void> }) {
  const [list, setList] = useState(ov.playlists[0].key);
  const [drag, setDrag] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [unmatched, setUnmatched] = useState<string[]>([]);
  const [playing, setPlaying] = useState<number | null>(null);
  const [adding, setAdding] = useState({ title: '', artist: '' });
  const locked = ov.phase !== 'lobby';
  const songs = ov.songs.filter((s) => s.list === list);
  const clip = ov.config.clipSec;

  useEffect(() => () => { player.pause(); clearTimeout(stopTimer); }, []);

  const stop = () => { player.pause(); clearTimeout(stopTimer); setPlaying(null); };
  const preview = (s: AdminSong) => {
    if (playing === s.id) return stop();
    if (!s.url) return;
    stop();
    player.src = s.url;
    player.onloadedmetadata = () => {
      // A clip that is already cut to length plays from its start, exactly as the TV does.
      if (Number.isFinite(player.duration) && player.duration > clip + 10 && s.start < player.duration - 5) player.currentTime = s.start;
    };
    player.play().then(() => { setPlaying(s.id); stopTimer = setTimeout(stop, clip * 1000); }).catch((e) => toast(`Couldn't play: ${(e as Error).message}`));
    player.onended = stop;
  };

  const upload = async (files: File[], only?: AdminSong) => {
    const mp3s = files.filter((f) => /\.mp3$/i.test(f.name) || f.type === 'audio/mpeg');
    const skipped = files.filter((f) => !mp3s.includes(f)).map((f) => `${f.name} (not an MP3)`);
    const jobs: { f: File; s: AdminSong }[] = [];
    for (const f of mp3s) {
      const s = only ?? matchSong(f.name, ov.songs);
      if (s) jobs.push({ f, s }); else skipped.push(f.name);
    }
    setUnmatched(skipped);
    if (!jobs.length) { if (skipped.length) toast('None of those files matched a song. See the list below.'); return; }
    setProgress({ done: 0, total: jobs.length });
    let done = 0;
    for (const { f, s } of jobs) {
      try { await apiBytes('PUT', `/admin/songs/${s.id}/file`, f, 'audio/mpeg'); done++; }
      catch (e) { toast(`${f.name}: ${(e as Error).message}`); }
      setProgress({ done, total: jobs.length });
    }
    setProgress(null);
    toast(`${done} song${done === 1 ? '' : 's'} uploaded`, 'ok');
    await refresh();
  };

  const call = async (fn: () => Promise<unknown>, ok?: string) => {
    try { await fn(); if (ok) toast(ok, 'ok'); await refresh(); } catch (e) { toast((e as Error).message); }
  };

  return (
    <div className="songs">
      <section className="panel">
        <div className="presets-head">
          <div>
            <h2>Songs</h2>
            <p className="help">Music rounds play your own MP3s. Songs are not included with the app: buy or download each one, then drop the files here.
              A {clip}-second clip plays for each song. Upload ready-cut clips, or whole songs and set where the clip starts.</p>
          </div>
          <button className="btn btn-ghost" onClick={() => call(() => api('POST', '/admin/songs/refresh'), 'Checked the files')}>↻ Check files</button>
        </div>
        <label className={`drop ${drag ? 'drag' : ''}`}
          onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
          onDrop={(e) => { e.preventDefault(); setDrag(false); void upload([...e.dataTransfer.files]); }}>
          {progress ? <strong>Uploading {progress.done + 1 > progress.total ? progress.total : progress.done + 1} of {progress.total}…</strong> : (
            <>
              <strong>Drop MP3s here, or click to choose</strong>
              <span>Lots at once is fine. Each file is matched to a song by its name, e.g. "Last Christmas - Wham!.mp3".</span>
            </>
          )}
          <input type="file" accept=".mp3,audio/mpeg" multiple hidden disabled={!!progress}
            onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ''; void upload(f); }} />
        </label>
        {unmatched.length > 0 && (
          <div className="warnings">
            <strong>Not matched to any song:</strong> {unmatched.join(', ')}.
            Rename the file to the name shown in the table, or use that song's own Upload button.
            <button className="link" onClick={() => setUnmatched([])}> Dismiss</button>
          </div>
        )}
      </section>

      <section className="panel">
        <div className="list-tabs">
          {ov.playlists.map((p) => {
            const all = ov.songs.filter((s) => s.list === p.key);
            const n = all.filter((s) => s.ready).length;
            return (
              <button key={p.key} className={`btn ${list === p.key ? 'on' : ''}`} onClick={() => setList(p.key)}>
                {p.name} <span className={`chip ${n === all.length ? 'chip-ok' : 'chip-hot'}`}>{n}/{all.length}</span>
              </button>
            );
          })}
        </div>
        <p className="help">Used by: {ov.rounds.filter((r) => r.list === list).map((r) => `Round ${r.order} "${r.name}"`).join(', ') || 'no round at the moment'}.
          Every card gets 15 of these songs at random, so a playlist needs at least 20.</p>
        <div className="table-wrap"><table className="ledger song-table"><thead>
          <tr><th /><th>Song</th><th>File name to use</th><th>Clip starts at</th><th /></tr>
        </thead><tbody>
          {songs.map((s) => (
            <tr key={s.id} className={s.ready ? '' : 'pending'}>
              <td>{s.ready
                ? <button className="icon play" title={`Play the ${clip}-second clip`} onClick={() => preview(s)}>{playing === s.id ? '■' : '▶'}</button>
                : <span className="chip chip-hot">No MP3</span>}</td>
              <td><strong>{s.title}</strong><div className="muted small">{s.artist}</div></td>
              <td className="code small">{s.fileName}</td>
              <td><StartInput song={s} onSave={(start) => call(() => api('PUT', `/admin/songs/${s.id}`, { start }))} /></td>
              <td className="till-actions">
                <label className="btn btn-sm btn-ghost">{s.ready ? 'Replace' : 'Upload'}
                  <input type="file" accept=".mp3,audio/mpeg" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void upload([f], s); }} />
                </label>
                {s.ready && <button className="btn btn-sm btn-ghost" onClick={() => { if (confirm(`Delete the MP3 for "${s.title}"?`)) void call(() => api('DELETE', `/admin/songs/${s.id}/file`)); }}>Delete MP3</button>}
                {!locked && <button className="icon" title="Remove this song from the playlist"
                  onClick={() => { if (confirm(`Take "${s.title}" out of the playlist?`)) void call(() => api('DELETE', `/admin/songs/${s.id}`)); }}>✕</button>}
              </td>
            </tr>
          ))}
        </tbody></table></div>
        {!locked && (
          <form className="row add-song" onSubmit={(e) => {
            e.preventDefault();
            void call(async () => { await api('POST', '/admin/songs', { ...adding, list }); setAdding({ title: '', artist: '' }); }, 'Song added');
          }}>
            <input placeholder="Song title" value={adding.title} maxLength={80} onChange={(e) => setAdding({ ...adding, title: e.target.value })} />
            <input placeholder="Artist" value={adding.artist} maxLength={80} onChange={(e) => setAdding({ ...adding, artist: e.target.value })} />
            <button className="btn" disabled={!adding.title.trim()}>+ Add a song</button>
          </form>
        )}
      </section>
    </div>
  );
}

function StartInput({ song, onSave }: { song: AdminSong; onSave: (start: number) => void }) {
  const [v, setV] = useState(String(song.start));
  const last = useRef(song.start);
  useEffect(() => { if (song.start !== last.current) { last.current = song.start; setV(String(song.start)); } }, [song.start]);
  const commit = () => {
    const n = Math.round(Number(v));
    if (!(n >= 0 && n <= 600)) { setV(String(song.start)); return; }
    if (n !== song.start) { last.current = n; onSave(n); }
  };
  return (
    <span className="start-input"><input className="cell-input num" type="number" min={0} max={600} value={v}
      onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} /> s</span>
  );
}
