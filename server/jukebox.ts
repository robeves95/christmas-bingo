// Christmas Day jukebox: two playlists of YouTube videos (dinner and party), one TV that plays them.
import express, { type Request, type RequestHandler, type Response, type Router } from 'express';
import { JUKE_MODES, JUKE_PER_PHONE, JUKE_QUEUE_MAX, type JukeFound, type JukeMode, type JukeState, type JukeTrack, type Jukebox } from '../shared/types.ts';
import { RuleError, type DB } from './engine.ts';
import { DEFAULT_TRACKS } from './jukebox-songs.ts';
import type { MediaStore, Store } from './store/types.ts';

interface Deps {
  db: DB;
  store: Store;
  media: MediaStore;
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
  return { mode: 'dinner', lists, volume: { dinner: 35, party: 90 }, shuffle: true, playing: false, nowId: null, nextId: null, queue: [], recent: [], seq: 0, guests: true, anySong: true, by: {}, nowBy: null, photos: [] };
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

/** YouTube's error codes for a video that will never play here: a bad id, removed, or blocked by its owner. */
const NEVER = [2, 100, 101, 150];

const playable = (j: Jukebox) => j.lists[j.mode].filter((t) => !t.bad);

/** The songs in YouTube's answer to a search: ordinary videos between 45 seconds and 12 minutes, no live streams. */
export function readSearch(answer: unknown): JukeFound[] {
  const out: JukeFound[] = [];
  const text = (v: unknown): string => {
    const o = v as { simpleText?: string; runs?: { text?: string }[] } | undefined;
    return o?.simpleText ?? (o?.runs ?? []).map((r) => r.text ?? '').join('');
  };
  const walk = (o: unknown, depth: number) => {
    if (!o || typeof o !== 'object' || depth > 40 || out.length >= 30) return;
    if (Array.isArray(o)) { for (const x of o) walk(x, depth + 1); return; }
    // The same song comes in a few shapes, depending on which of YouTube's front ends answered.
    const box = o as { videoRenderer?: Record<string, unknown>; videoWithContextRenderer?: Record<string, unknown>; compactVideoRenderer?: Record<string, unknown> };
    const v = box.videoRenderer ?? box.videoWithContextRenderer ?? box.compactVideoRenderer;
    if (v) {
      const videoId = String(v.videoId ?? '');
      const length = text(v.lengthText);
      const parts = length.split(':').map(Number);
      const secs = parts.length && parts.every(Number.isFinite) ? parts.reduce((a, n) => a * 60 + n, 0) : 0;
      if (/^[\w-]{11}$/.test(videoId) && secs >= 45 && secs <= 720 && !out.some((s) => s.videoId === videoId)) {
        out.push({ videoId, length, ...splitTitle(text(v.title ?? v.headline).replace(/[\u0000-\u001f<>]/g, ' '), text(v.ownerText ?? v.longBylineText ?? v.shortBylineText)) });
      }
      return;
    }
    for (const x of Object.values(o)) walk(x, depth + 1);
  };
  walk(answer, 0);
  return out;
}

/** Chooses what follows `after`: the host's queue first, then shuffle (avoiding recent songs) or list order. */
function pick(j: Jukebox, after: string | null, rng: () => number): string | null {
  const ok = playable(j);
  while (j.queue.length) {
    const id = j.queue[0];
    if (ok.some((t) => t.id === id) && id !== after) return id;
    j.queue.shift();
  }
  // A guest's YouTube find only plays when asked for, never by shuffle.
  const pool = ok.filter((t) => t.id !== after && !t.guest);
  if (!pool.length) return ok.find((t) => !t.guest)?.id ?? null;
  if (!j.shuffle) {
    const all = j.lists[j.mode];
    const at = all.findIndex((t) => t.id === after);
    for (let i = 1; i <= all.length; i++) { const t = all[(at + i) % all.length]; if (!t.bad && !t.guest && t.id !== after) return t.id; }
  }
  const avoid = new Set(j.recent.slice(0, Math.floor(pool.length * 0.6)));
  const fresh = pool.filter((t) => !avoid.has(t.id));
  const from = fresh.length ? fresh : pool;
  return from[Math.floor(rng() * from.length)].id;
}

export function mountJukebox(app: Router, api: Router, { db, store, media, now, rng, mutate, wrap, sse, fetch: doFetch = fetch }: Deps) {
  const clients = new Set<Response>();
  /** Which phone asked for each waiting song (kept off the public state). */
  const phones = new Map<string, string>();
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
    j.nowBy = chosen && chosen in j.by ? j.by[chosen] : null;
    if (chosen) { delete j.by[chosen]; phones.delete(chosen); }
    if (chosen) j.recent = [chosen, ...j.recent.filter((r) => r !== chosen)].slice(0, 200);
    j.nextId = chosen ? pick(j, chosen, rng) : null;
    if (j.nextId === j.nowId) j.nextId = null;
    j.seq += 1;
    if (!chosen) j.playing = false;
    sweep(j);
  }
  /** Guests' YouTube finds leave the lists once played (or once nobody is waiting for them). */
  function sweep(j: Jukebox) {
    for (const m of JUKE_MODES) j.lists[m] = j.lists[m].filter((t) => !t.guest || (m === j.mode && (t.id === j.nowId || j.queue.includes(t.id))));
  }
  /** Keep "now" and "next" pointing at songs that still exist and can be played. */
  function tidy(j: Jukebox) {
    const ok = playable(j);
    for (const id of Object.keys(j.by)) if (!j.queue.includes(id)) { delete j.by[id]; phones.delete(id); }
    if (j.nowId && !ok.some((t) => t.id === j.nowId)) { j.nextId = null; start(j); return; }
    if (!j.nowId && ok.length && j.playing) { start(j); return; }
    if (j.nowId) { j.nextId = pick(j, j.nowId, rng); if (j.nextId === j.nowId) j.nextId = null; }
    sweep(j);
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
    const code = req.body?.code;
    // A dropped connection is not the song's fault: skip it this time, but keep it in the list.
    const never = typeof code !== 'number' || NEVER.includes(code);
    await change((j) => {
      if (seq !== j.seq) return;
      const t = j.lists[j.mode].find((x) => x.id === j.nowId);
      if (t && never) t.bad = true;
      j.nextId = j.nextId === j.nowId ? null : j.nextId;
      start(j);
    });
    res.json({ ok: true });
  }));

  /** Ask YouTube whether a video can be played here, and what it is called. */
  async function lookUp(videoId: string): Promise<{ artist: string; title: string } | 'blocked' | 'missing'> {
    const r = await doFetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoId}`)}`,
      { signal: AbortSignal.timeout(8000) });
    if (r.status === 401 || r.status === 403) return 'blocked';
    if (!r.ok) return 'missing';
    const d = await r.json() as { title?: string; author_name?: string };
    return splitTitle(String(d.title ?? videoId), String(d.author_name ?? ''));
  }

  // ---- finding any song on YouTube from a phone ----
  const found = new Map<string, { at: number; songs: JukeFound[] }>();
  let searching = 0;
  app.get('/api/jukebox/search', wrap(async (req, res) => {
    const q = String(req.query.q ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!db.jukebox.guests || !db.jukebox.anySong) throw new RuleError('Searching is switched off right now.', 403);
    if (q.length < 2) { res.json({ songs: [] }); return; }
    const key = q.toLowerCase();
    const hit = found.get(key);
    if (hit && now() - hit.at < 30 * 60_000) { res.json({ songs: hit.songs }); return; }
    if (searching >= 6) throw new RuleError('The jukebox is busy. Try again in a moment.', 429);
    searching += 1;
    try {
      // Three ways in: YouTube sometimes refuses one of them from a cloud server.
      const ask = (clientName: string, clientVersion: string, agent: string) => async () => {
        const r = await doFetch('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', {
          method: 'POST', signal: AbortSignal.timeout(7000),
          headers: { 'Content-Type': 'application/json', 'User-Agent': agent, 'Accept-Language': 'en-GB,en;q=0.9', Origin: 'https://www.youtube.com', 'X-Youtube-Client-Version': clientVersion },
          // "EgIQAQ==" asks for videos only (no channels or playlists).
          body: JSON.stringify({ context: { client: { clientName, clientVersion, hl: 'en', gl: 'GB' } }, query: q, params: 'EgIQAQ%3D%3D' }),
        });
        if (!r.ok) throw new Error(`${clientName} ${r.status}`);
        return readSearch(await r.json());
      };
      const desktop = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
      const phone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
      const page = async () => {
        const r = await doFetch(`https://www.youtube.com/results?search_query=${encodeURIComponent(q)}&sp=EgIQAQ%253D%253D&hl=en&gl=GB`, {
          signal: AbortSignal.timeout(9000), headers: { 'User-Agent': desktop, 'Accept-Language': 'en-GB,en;q=0.9', Cookie: 'SOCS=CAI; CONSENT=YES+1' },
        });
        if (!r.ok) throw new Error(`page ${r.status}`);
        const html = await r.text();
        const at = html.indexOf('ytInitialData = ');
        const end = at < 0 ? -1 : html.indexOf(';</script>', at);
        if (end < 0) throw new Error(`page had no results (${html.length} bytes)`);
        return readSearch(JSON.parse(html.slice(at + 16, end)));
      };
      // All three at once, and the first that finds songs wins: from the live server the first two often just hang.
      let songs: JukeFound[] = [];
      const why: string[] = [];
      await new Promise<void>((done) => {
        const ways = [page, ask('WEB', '2.20241201.00.00', desktop), ask('MWEB', '2.20241201.00.00', phone)];
        let left = ways.length;
        for (const way of ways) {
          way().then((got) => { if (got.length && !songs.length) { songs = got.slice(0, 12); done(); } else if (!got.length) why.push('empty'); },
            (e) => { why.push(String((e as Error).message).slice(0, 60)); })
            .finally(() => { left -= 1; if (!left) done(); });
        }
      });
      if (!songs.length && why.some((w) => w !== 'empty')) {
        console.warn(`jukebox search failed for "${q}": ${why.join('; ')}`);
        res.status(502).json({ error: 'Could not reach YouTube. Try again.', detail: why.join('; ') });
        return;
      }
      if (found.size > 300) found.clear();
      found.set(key, { at: now(), songs });
      res.json({ songs });
    } catch (e) {
      if (e instanceof RuleError) throw e;
      throw new RuleError('Could not reach YouTube. Try again.', 502);
    } finally { searching -= 1; }
  }));

  /** A guest picks a song from their phone: it joins the line behind anything already asked for. */
  app.post('/api/jukebox/request', wrap(async (req, res) => {
    const phone = String(req.body?.phone ?? '').slice(0, 40);
    const name = String(req.body?.name ?? '').replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 20);
    if (!phone) throw new RuleError('Reload the page and try again.', 400);
    if (!name) throw new RuleError('Add your name first, so everyone knows whose pick it is.', 400);
    /** Things that stop a pick whatever the song is. */
    const allowed = (j: Jukebox) => {
      if (!j.guests) throw new RuleError('The jukebox is not taking requests right now.', 403);
      if (j.queue.length >= JUKE_QUEUE_MAX) throw new RuleError('The jukebox is full for now. Try again after a few songs.', 409);
      if (j.queue.filter((q) => phones.get(q) === phone).length >= JUKE_PER_PHONE) {
        throw new RuleError(`You have ${JUKE_PER_PHONE} songs waiting. Pick another when one has played.`, 409);
      }
    };
    // A song found on YouTube is looked up first (can it be played here, what is it called), then joins the list as a guest.
    let fresh: JukeTrack | null = null;
    let id = String(req.body?.id ?? '');
    if (!id && req.body?.videoId !== undefined) {
      const videoId = String(req.body.videoId);
      if (!/^[\w-]{11}$/.test(videoId)) throw new RuleError('That is not a YouTube video.', 400);
      if (!db.jukebox.anySong) throw new RuleError('Only songs on the jukebox list can be picked right now.', 403);
      allowed(db.jukebox);
      const m = db.jukebox.mode;
      id = `${m[0]}-${videoId}`;
      const have = db.jukebox.lists[m].find((t) => t.videoId === videoId);
      if (have?.bad) throw new RuleError('That video would not play here. Try another version of the song.', 409);
      if (!have) {
        const info = await lookUp(videoId).catch(() => null);
        if (info === null) throw new RuleError('Could not reach YouTube. Try again.', 502);
        if (info === 'blocked') throw new RuleError('Its owner does not let that video play outside YouTube. Try another version of the song.', 409);
        if (info === 'missing') throw new RuleError('YouTube does not have that video any more.', 404);
        fresh = { id, videoId, ...info, guest: true };
      } else id = have.id;
    }
    let place = 0;
    await change((j) => {
      allowed(j);
      if (fresh && fresh.id[0] === j.mode[0] && !j.lists[j.mode].some((t) => t.id === fresh!.id)) j.lists[j.mode].push(fresh);
      const t = playable(j).find((x) => x.id === id);
      if (!t) throw new RuleError('That song is not on the jukebox right now.', 404);
      if (id === j.nowId) throw new RuleError('That one is playing right now!', 409);
      if (j.queue.includes(id)) throw new RuleError('Someone has already picked that one. It is on its way.', 409);
      j.queue.push(id);
      j.by[id] = name;
      phones.set(id, phone);
      if (!j.playing && !j.nowId) { j.playing = true; start(j); } else tidy(j);
      place = j.queue.indexOf(id) + 1;
    });
    res.json({ ok: true, place });
  }));

  const mode = (v: unknown): JukeMode => { if (v !== 'dinner' && v !== 'party') throw new RuleError('Pick dinner or party.', 400); return v; };

  api.post('/jukebox/mode', wrap(async (req, res) => {
    const m = mode(req.body?.mode);
    await change((j) => { if (j.mode === m) return; j.mode = m; j.queue = []; j.by = {}; phones.clear(); j.nowId = null; j.nextId = null; j.nowBy = null; if (j.playing) start(j); else j.seq += 1; });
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
  api.post('/jukebox/guests', wrap(async (req, res) => { await change((j) => { j.guests = !!req.body?.on; }); res.json(state()); }));
  api.post('/jukebox/anysong', wrap(async (req, res) => { await change((j) => { j.anySong = !!req.body?.on; }); res.json(state()); }));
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
  // ---- the host's pictures ----
  app.get('/api/jukebox/photo/:id', wrap(async (req, res) => {
    const p = db.jukebox.photos.find((x) => x.id === req.params.id);
    if (!p) { res.status(404).json({ error: 'Not found.' }); return; }
    res.set('Cache-Control', 'private, max-age=300').redirect(302, await media.playbackUrl(p.path));
  }));
  api.post('/jukebox/photo', express.raw({ type: ['image/png', 'image/jpeg', 'image/webp'], limit: '8mb' }), wrap(async (req, res) => {
    const data = req.body as Buffer;
    const type = String(req.get('content-type') ?? '').split(';')[0];
    const ext = ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' } as Record<string, string>)[type];
    if (!ext || !Buffer.isBuffer(data) || data.length < 100) throw new RuleError('That needs to be a JPEG, PNG or WebP picture.', 400);
    if (db.jukebox.photos.length >= 8) throw new RuleError('Eight pictures is the most. Remove one first.', 409);
    const id = `p${now().toString(36)}${Math.floor(rng() * 1e6).toString(36)}`;
    const path = `jukebox/${id}.${ext}`;
    await media.putObject(path, data, type);
    await change((j) => { j.photos.push({ id, path }); });
    res.json(state());
  }));
  api.post('/jukebox/photo/remove', wrap(async (req, res) => {
    const id = String(req.body?.id ?? '');
    const p = db.jukebox.photos.find((x) => x.id === id);
    if (p) { await media.remove(p.path).catch(() => undefined); await change((j) => { j.photos = j.photos.filter((x) => x.id !== id); }); }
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
