// Christmas Day jukebox: two playlists of YouTube videos (dinner and party), one TV that plays them.
import type { Request, RequestHandler, Response, Router } from 'express';
import { JUKE_MODES, type JukeMode, type JukeState, type JukeTrack, type Jukebox } from '../shared/types.ts';
import { RuleError, type DB } from './engine.ts';
import { DEFAULT_TRACKS } from './jukebox-songs.ts';
import type { Store } from './store/types.ts';

interface Deps {
  db: DB;
  store: Store;
  now: () => number;
  rng: () => number;
  mutate<T>(fn: () => Promise<T> | T): Promise<T>;
  wrap(fn: (req: Request, res: Response) => Promise<unknown>): RequestHandler;
  sse(res: Response): void;
  fetch?: typeof fetch;
}

export function defaultJukebox(): Jukebox {
  const lists = { dinner: [] as JukeTrack[], party: [] as JukeTrack[] };
  for (const mode of JUKE_MODES) {
    lists[mode] = DEFAULT_TRACKS[mode].map(([videoId, artist, title]) => ({ id: `${mode[0]}-${videoId}`, videoId, artist, title }));
  }
  return { mode: 'dinner', lists, volume: { dinner: 35, party: 90 }, shuffle: true, playing: false, nowId: null, nextId: null, queue: [], recent: [], seq: 0 };
}

/** The 11-character video id in a YouTube link (or a bare id), or null. */
export function videoIdOf(link: string): string | null {
  const s = link.trim();
  if (/^[\w-]{11}$/.test(s)) return s;
  try {
    const u = new URL(/^https?:\/\//.test(s) ? s : `https://${s}`);
    const host = u.hostname.replace(/^(www|m|music)\./, '');
    let id: string | null = null;
    if (host === 'youtu.be') id = u.pathname.slice(1).split('/')[0];
    else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
      id = u.searchParams.get('v') ?? /^\/(?:embed|shorts|live|v)\/([\w-]{11})/.exec(u.pathname)?.[1] ?? null;
    }
    return id && /^[\w-]{11}$/.test(id) ? id : null;
  } catch { return null; }
}

/** "Wham! - Last Christmas (Official Video)" -> artist and a tidy title. */
export function splitTitle(raw: string, channel: string): { artist: string; title: string } {
  const clean = (s: string) => s.replace(/\s*[([][^)\]]*(official|video|audio|lyric|remaster|visuali[sz]er|4k|hd|hq)[^)\]]*[)\]]/gi, '')
    .replace(/\s+/g, ' ').trim();
  const m = /^(.{2,60}?)\s+[-–—|:]\s+(.+)$/.exec(raw);
  const artist = m ? m[1] : channel.replace(/\s*-\s*Topic$/i, '').replace(/VEVO$/i, '').trim();
  return { artist: clean(artist).slice(0, 60), title: (clean(m ? m[2] : raw) || raw).replace(/^["“]|["”]$/g, '').slice(0, 90) };
}

const playable = (j: Jukebox) => j.lists[j.mode].filter((t) => !t.bad);

/** Chooses what follows `after`: the host's queue first, then shuffle (avoiding recent songs) or list order. */
function pick(j: Jukebox, after: string | null, rng: () => number): string | null {
  const ok = playable(j);
  while (j.queue.length) {
    const id = j.queue[0];
    if (ok.some((t) => t.id === id) && id !== after) return id;
    j.queue.shift();
  }
  const pool = ok.filter((t) => t.id !== after);
  if (!pool.length) return ok[0]?.id ?? null;
  if (!j.shuffle) {
    const all = j.lists[j.mode];
    const at = all.findIndex((t) => t.id === after);
    for (let i = 1; i <= all.length; i++) { const t = all[(at + i) % all.length]; if (!t.bad && t.id !== after) return t.id; }
  }
  const avoid = new Set(j.recent.slice(0, Math.floor(pool.length * 0.6)));
  const fresh = pool.filter((t) => !avoid.has(t.id));
  const from = fresh.length ? fresh : pool;
  return from[Math.floor(rng() * from.length)].id;
}

export function mountJukebox(app: Router, api: Router, { db, store, now, rng, mutate, wrap, sse, fetch: doFetch = fetch }: Deps) {
  const clients = new Set<Response>();
  const state = (): JukeState => ({ ...db.jukebox, serverTime: now() });
  const push = () => {
    const payload = JSON.stringify(state());
    for (const res of clients) res.write(`event: jukebox\ndata: ${payload}\n\n`);
  };
  const change = (fn: (j: Jukebox) => void) => mutate(async () => { fn(db.jukebox); await store.saveJukebox(db.jukebox); }).then(push);

  /** Start a song (the given one, or whatever is up next) and line up the one after. */
  function start(j: Jukebox, id?: string | null) {
    const ok = playable(j);
    const chosen = (id && ok.find((t) => t.id === id)?.id) || (j.nextId && ok.find((t) => t.id === j.nextId)?.id) || pick(j, j.nowId, rng);
    j.queue = j.queue.filter((q) => q !== chosen);
    j.nowId = chosen ?? null;
    if (chosen) j.recent = [chosen, ...j.recent.filter((r) => r !== chosen)].slice(0, 200);
    j.nextId = chosen ? pick(j, chosen, rng) : null;
    if (j.nextId === j.nowId) j.nextId = null;
    j.seq += 1;
    if (!chosen) j.playing = false;
  }
  /** Keep "now" and "next" pointing at songs that still exist and can be played. */
  function tidy(j: Jukebox) {
    const ok = playable(j);
    if (j.nowId && !ok.some((t) => t.id === j.nowId)) { j.nextId = null; start(j); return; }
    if (!j.nowId && ok.length && j.playing) { start(j); return; }
    if (j.nowId) { j.nextId = pick(j, j.nowId, rng); if (j.nextId === j.nowId) j.nextId = null; }
  }

  app.get('/api/jukebox/state', (_req, res) => { res.set('Cache-Control', 'no-store').json(state()); });
  app.get('/api/jukebox/stream', (req, res) => {
    sse(res);
    res.write(`retry: 2000\nevent: jukebox\ndata: ${JSON.stringify(state())}\n\n`);
    clients.add(res);
    const ping = setInterval(() => res.write(`event: ping\ndata: ${now()}\n\n`), 15_000);
    req.on('close', () => { clearInterval(ping); clients.delete(res); });
  });
  // The TV reports how the song went. `seq` must be the song now playing, so a late or repeated report does nothing.
  app.post('/api/jukebox/ended', wrap(async (req, res) => {
    const seq = Number(req.body?.seq);
    await change((j) => { if (seq === j.seq && j.playing) start(j); });
    res.json({ ok: true });
  }));
  app.post('/api/jukebox/failed', wrap(async (req, res) => {
    const seq = Number(req.body?.seq);
    await change((j) => {
      if (seq !== j.seq) return;
      const t = j.lists[j.mode].find((x) => x.id === j.nowId);
      if (t) t.bad = true;
      j.nextId = j.nextId === j.nowId ? null : j.nextId;
      start(j);
    });
    res.json({ ok: true });
  }));

  const mode = (v: unknown): JukeMode => { if (v !== 'dinner' && v !== 'party') throw new RuleError('Pick dinner or party.', 400); return v; };

  api.post('/jukebox/mode', wrap(async (req, res) => {
    const m = mode(req.body?.mode);
    await change((j) => { if (j.mode === m) return; j.mode = m; j.queue = []; j.nowId = null; j.nextId = null; start(j); });
    res.json(state());
  }));
  api.post('/jukebox/play', wrap(async (_req, res) => {
    await change((j) => {
      if (!playable(j).length) throw new RuleError('There are no songs in this list yet.', 409);
      j.playing = true;
      if (!j.nowId) start(j);
    });
    res.json(state());
  }));
  api.post('/jukebox/pause', wrap(async (_req, res) => { await change((j) => { j.playing = false; }); res.json(state()); }));
  api.post('/jukebox/skip', wrap(async (_req, res) => { await change((j) => { start(j); }); res.json(state()); }));
  api.post('/jukebox/shuffle', wrap(async (req, res) => { await change((j) => { j.shuffle = !!req.body?.on; tidy(j); }); res.json(state()); }));
  api.post('/jukebox/volume', wrap(async (req, res) => {
    const v = Math.round(Number(req.body?.volume));
    if (!(v >= 0 && v <= 100)) throw new RuleError('Volume is 0 to 100.', 400);
    await change((j) => { j.volume[j.mode] = v; });
    res.json(state());
  }));
  /** Play this one now. */
  api.post('/jukebox/now', wrap(async (req, res) => {
    const id = String(req.body?.id ?? '');
    await change((j) => {
      if (!playable(j).some((t) => t.id === id)) throw new RuleError('That song is not in this list.', 404);
      j.playing = true;
      start(j, id);
    });
    res.json(state());
  }));
  /** Play this one next (after anything already asked for). */
  api.post('/jukebox/queue', wrap(async (req, res) => {
    const id = String(req.body?.id ?? '');
    await change((j) => {
      if (!playable(j).some((t) => t.id === id)) throw new RuleError('That song is not in this list.', 404);
      if (id !== j.nowId && !j.queue.includes(id)) j.queue.push(id);
      tidy(j);
    });
    res.json(state());
  }));
  api.post('/jukebox/unqueue', wrap(async (req, res) => {
    const id = String(req.body?.id ?? '');
    await change((j) => { j.queue = j.queue.filter((q) => q !== id); tidy(j); });
    res.json(state());
  }));

  /** Add songs from YouTube links (one per line) or video ids. Names come from YouTube itself. */
  api.post('/jukebox/add', wrap(async (req, res) => {
    const m = mode(req.body?.mode);
    const lines = [...String(req.body?.links ?? '').split(/[\s,]+/), ...(Array.isArray(req.body?.videoIds) ? req.body.videoIds.map(String) : [])]
      .map((s) => s.trim()).filter(Boolean).slice(0, 300);
    const ids: string[] = [];
    const problems: string[] = [];
    for (const line of lines) {
      const id = videoIdOf(line);
      if (!id) problems.push(`Not a YouTube video link: ${line.slice(0, 60)}`);
      else if (!ids.includes(id)) ids.push(id);
    }
    const have = new Set(db.jukebox.lists[m].map((t) => t.videoId));
    const found: JukeTrack[] = [];
    let already = 0;
    const todo = ids.filter((id) => { if (have.has(id)) { already += 1; return false; } return true; });
    for (let i = 0; i < todo.length; i += 8) {
      await Promise.all(todo.slice(i, i + 8).map(async (videoId) => {
        try {
          const r = await doFetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}`,
            { signal: AbortSignal.timeout(8000) });
          if (r.status === 401 || r.status === 403) { problems.push(`${videoId}: its owner does not allow playing it outside YouTube.`); return; }
          if (!r.ok) { problems.push(`${videoId}: YouTube does not have this video.`); return; }
          const d = await r.json() as { title?: string; author_name?: string };
          found.push({ id: `${m[0]}-${videoId}`, videoId, ...splitTitle(String(d.title ?? videoId), String(d.author_name ?? '')) });
        } catch { problems.push(`${videoId}: could not reach YouTube. Try again.`); }
      }));
    }
    found.sort((a, b) => todo.indexOf(a.videoId) - todo.indexOf(b.videoId));
    if (found.length) await change((j) => { j.lists[m].push(...found.filter((t) => !j.lists[m].some((x) => x.videoId === t.videoId))); tidy(j); });
    res.json({ added: found.length, already, problems, state: state() });
  }));
  api.put('/jukebox/track', wrap(async (req, res) => {
    const m = mode(req.body?.mode);
    const id = String(req.body?.id ?? '');
    const text = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
    await change((j) => {
      const t = j.lists[m].find((x) => x.id === id);
      if (!t) throw new RuleError('That song has gone.', 404);
      if (req.body?.title !== undefined) t.title = text(req.body.title, 90) || t.title;
      if (req.body?.artist !== undefined) t.artist = text(req.body.artist, 60);
      if (req.body?.bad === false) delete t.bad;
      tidy(j);
    });
    res.json(state());
  }));
  api.post('/jukebox/remove', wrap(async (req, res) => {
    const m = mode(req.body?.mode);
    const ids = new Set<string>(Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [String(req.body?.id ?? '')]);
    await change((j) => {
      j.lists[m] = j.lists[m].filter((t) => !ids.has(t.id));
      j.queue = j.queue.filter((q) => !ids.has(q));
      if (m === j.mode) tidy(j);
    });
    res.json(state());
  }));
  /** Put the starter songs back (keeps anything added since). */
  api.post('/jukebox/defaults', wrap(async (req, res) => {
    const m = mode(req.body?.mode);
    await change((j) => {
      const have = new Set(j.lists[m].map((t) => t.videoId));
      j.lists[m].push(...defaultJukebox().lists[m].filter((t) => !have.has(t.videoId)));
      tidy(j);
    });
    res.json(state());
  }));
}
