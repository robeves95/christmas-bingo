import compression from 'compression';
import express, { type NextFunction, type Request, type Response } from 'express';
import { randomInt, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { CALLS } from '../shared/fun.ts';
import { fileNameFor, PLAYLISTS, SONGS_PREFIX } from '../shared/songs.ts';
import type {
  AdminSong, Clip, HostItem, HostView, NightCheck, Overview, Phase, PlayerView, PublicState, Round, Song, Ticket, WinKind,
} from '../shared/types.ts';
import { PHASES, WIN_KINDS } from '../shared/types.ts';
import { Auth } from './auth.ts';
import {
  adminPlayers, advance, autoStep, award, claimBingo, cleanName, cleanRounds, currentRound, draw, emptyClip, meView,
  nextCallAt, playerName, prizeAmounts, publicState, resolve, RuleError, sortedRounds, type DB,
} from './engine.ts';
import {
  avatarStatus, checkKey, clipStatus, draftCall, draftFalseCall, draftFinale, draftRoundIntro, draftWelcome, listVoices,
  MODELS, draftWinner, nameText, speak, winnerLine,
} from './host.ts';
import { mountJukebox } from './jukebox.ts';
import { mountNight } from './night.ts';
import { LocalMediaStore } from './store/file.ts';
import type { MediaStore, Store } from './store/types.ts';

export interface AppOptions {
  store: Store;
  media: MediaStore;
  password: string;
  secret: string;
  webDir?: string;
  /** Where players reach the app, e.g. https://bingo.fordycechristmas.app (used in ticket QR codes). */
  publicUrl?: string;
  now?: () => number;
  rng?: () => number;
  /** How the night reaches the other games (swapped in tests). */
  fetch?: typeof fetch;
}

const id = () => randomUUID().replace(/-/g, '').slice(0, 16);
// No 0/O or 1/I/L: the code is also printed on the ticket for typing in by hand.
const CODE_CHARS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const newCode = () => Array.from({ length: 6 }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join('');
const isMp3 = (d: Buffer) => d.subarray(0, 3).toString('latin1') === 'ID3' || (d[0] === 0xff && (d[1] & 0xe0) === 0xe0);

export async function createApp(opts: AppOptions) {
  const { store, media } = opts;
  const now = opts.now ?? Date.now;
  const rng = opts.rng ?? Math.random;
  const auth = new Auth(opts.password, opts.secret);
  const db: DB = await store.load();

  // ---- serialised mutations + broadcast -------------------------------------------------
  let queue: Promise<unknown> = Promise.resolve();
  function mutate<T>(fn: () => Promise<T> | T): Promise<T> {
    const run = queue.then(fn);
    queue = run.catch(() => undefined);
    return run.then(async (v) => { await broadcast(); return v; });
  }
  /** Saves the night's position: the meta and the round being played. */
  async function saveGame() {
    const r = currentRound(db);
    await Promise.all([store.saveMeta(db.meta), ...(r ? [store.saveRound(r)] : [])]);
  }

  // ---- undo: the last few positions of the night -------------------------------------------
  const history: string[] = [];
  const snapshot = () => {
    history.push(JSON.stringify({ meta: db.meta, rounds: db.rounds }));
    if (history.length > 60) history.shift();
  };

  // ---- songs: which MP3s are in the bucket ---------------------------------------------------
  let songFiles: { names: Set<string>; at: number } | null = null;
  async function songNames(): Promise<Set<string>> {
    if (!songFiles || now() - songFiles.at > 30_000) {
      const names = await media.list(SONGS_PREFIX).catch((e) => { console.error('list songs', e); return [] as string[]; });
      songFiles = { names: new Set(names), at: now() };
    }
    return songFiles.names;
  }
  const sign = (p: string | null | undefined) => (p ? media.playbackUrl(p).catch(() => null) : Promise.resolve(null));
  async function songUrl(s: Song | undefined): Promise<string | null> {
    if (!s) return null;
    const p = SONGS_PREFIX + s.fileName;
    return (await songNames()).has(p) ? sign(p) : null;
  }

  // ---- Virtual Host cues: what the TV should say now ------------------------------------------
  let cueSeq = now();
  let cue: { id: number; at: number; parts: { audio: string; video: string | null }[] } | null = null;
  function setCue(clips: (Clip | undefined)[]) {
    if (!db.host.enabled) return;
    const parts = clips.flatMap((c) => (c?.audio
      ? [{ audio: c.audio.path, video: avatarStatus(c) === 'ready' ? c.avatar!.path : null }]
      : []));
    cue = { id: ++cueSeq, at: now(), parts };
  }
  const stopHost = () => { if (cue?.parts.length) setCue([]); };
  function clipsFor(phase: Phase, prev: Phase | null): (Clip | undefined)[] {
    const r = currentRound(db);
    switch (phase) {
      case 'lobby': return [db.host.welcome]; // only reached by "replay" before the night starts
      case 'intro': return [...(prev === 'lobby' ? [db.host.welcome] : []), r?.host?.intro];
      case 'finale': return [db.host.finale];
      default: return [];
    }
  }
  // Name clips: the host saying each player's name, made once sales close so a win can be announced at once.
  const nameReady = (t: Ticket) => !!t.name && !!t.nameAudio && t.nameAudio.name === t.name
    && t.nameAudio.voiceId === db.host.voiceId && t.nameAudio.modelId === db.host.modelId;
  const names = { busy: false, again: false, error: null as string | null };
  function makeNames() {
    const key = db.secrets.elevenLabsKey;
    if (!db.host.enabled || !db.host.live || !key || !db.host.voiceId) return;
    if (names.busy) { names.again = true; return; }
    names.busy = true;
    names.error = null;
    void (async () => {
      do {
        names.again = false;
        for (const id of db.tickets.filter((t) => !t.voided && t.name && !nameReady(t)).map((t) => t.id)) {
          const t = db.tickets.find((x) => x.id === id);
          const { voiceId, modelId } = db.host;
          if (!t?.name || t.voided || nameReady(t) || !voiceId) continue;
          const name = t.name;
          const audio = await speak(key, voiceId, modelId, nameText(name));
          const objectPath = `audio/name-${t.id}-${now()}.mp3`;
          await media.putObject(objectPath, audio, 'audio/mpeg');
          await mutate(async () => {
            const cur = db.tickets.find((x) => x.id === id);
            if (!cur) { await media.remove(objectPath).catch(() => undefined); return; }
            const old = cur.nameAudio;
            cur.nameAudio = { path: objectPath, name, voiceId, modelId };
            await store.saveTicket(cur);
            if (old) await media.remove(old.path).catch(() => undefined);
          });
        }
      } while (names.again);
    })().catch((e) => { names.error = (e as Error).message; console.error('name clips', e); })
      .finally(() => { names.busy = false; });
  }
  /** Once the night has started, a new or changed name gets its clip straight away. */
  const namesChanged = () => { if (db.meta.phase !== 'lobby') makeNames(); };

  /** The host names the winner: a ready-made "we have a winner" line (with its video, if it has one), then
   *  each winner's name clip. If any of those is missing the whole line is made on the spot instead, which
   *  arrives a few seconds into the celebration. */
  let liveClip: string | null = null;
  function announceWinner() {
    const r = currentRound(db);
    const key = db.secrets.elevenLabsKey;
    const { voiceId, modelId } = db.host;
    if (!r?.claim || !db.host.enabled || !db.host.live) return;
    const who = r.claim.ticketIds.map((id) => db.tickets.find((t) => t.id === id));
    const line = db.host.winners?.[who.length > 1 ? 'tie' : r.claim.kind];
    if (line?.audio && clipStatus(line, db.host) === 'ready' && who.length && who.every((t) => t && nameReady(t))) {
      cue = {
        id: ++cueSeq, at: now(),
        parts: [
          { audio: line.audio.path, video: avatarStatus(line) === 'ready' ? line.avatar!.path : null },
          ...who.map((t) => ({ audio: t!.nameAudio!.path, video: null })),
        ],
      };
      return;
    }
    if (!key || !voiceId) return;
    const claimAt = r.claim.at;
    const s = (publicState(db, now()).round?.claim)!;
    const text = winnerLine(s.winners.map((w) => w.name), s.kind, s.amountEach, s.bonus);
    void (async () => {
      const audio = await speak(key, voiceId, modelId, text);
      const objectPath = `audio/live-${now()}.mp3`;
      await media.putObject(objectPath, audio, 'audio/mpeg');
      await mutate(async () => {
        if (currentRound(db)?.claim?.at !== claimAt) { await media.remove(objectPath).catch(() => undefined); return; }
        const old = liveClip;
        liveClip = objectPath;
        cue = { id: ++cueSeq, at: now(), parts: [{ audio: objectPath, video: null }] };
        if (old) await media.remove(old).catch(() => undefined);
      });
    })().catch((e) => console.error('live host', e));
  }

  // ---- state for the TV and the phones ---------------------------------------------------------
  async function state(): Promise<PublicState> {
    const s = publicState(db, now());
    const r = currentRound(db);
    if (s.round?.call && r) {
      const n = s.round.call.n;
      s.round.call.audioUrl = r.type === 'music'
        ? await songUrl(db.songs.find((x) => x.id === n))
        : db.host.enabled ? await sign(db.host.calls[String(n)]?.audio?.path) : null;
    }
    if (db.host.enabled && cue) {
      const parts = await Promise.all(cue.parts.map(async (p) => ({ audio: await sign(p.audio), video: await sign(p.video) })));
      const ok = parts.filter((p): p is { audio: string; video: string | null } => !!p.audio);
      s.host.cue = { id: cue.id, at: cue.at, urls: ok.map((p) => p.audio), videos: ok.map((p) => p.video) };
    }
    return s;
  }

  const lockedUntil = new Map<string, number>();
  const tvClients = new Set<Response>();
  const phoneClients = new Map<Response, string>(); // -> ticket id
  const me = (t: Ticket) => meView(db, t, lockedUntil.get(t.id) ?? 0);
  async function broadcast() {
    if (!tvClients.size && !phoneClients.size) return;
    const payload = JSON.stringify(await state());
    for (const res of tvClients) res.write(`event: state\ndata: ${payload}\n\n`);
    for (const [res, ticketId] of phoneClients) {
      const t = db.tickets.find((x) => x.id === ticketId);
      if (t) res.write(`event: view\ndata: {"state":${payload},"me":${JSON.stringify(me(t))}}\n\n`);
    }
  }

  // A song's title appears on the TV once its clip has played: push that moment out.
  let revealTimer: ReturnType<typeof setTimeout> | null = null;
  function afterCall() {
    stopHost();
    const r = currentRound(db);
    if (revealTimer) clearTimeout(revealTimer);
    if (r?.type === 'music') {
      revealTimer = setTimeout(() => { broadcast().catch(() => undefined); }, db.config.clipSec * 1000 + 100);
      revealTimer.unref();
    }
  }

  // Automatic calling.
  const ticker = setInterval(() => {
    const r = currentRound(db);
    if (!r || db.meta.phase !== 'playing') return;
    const due = nextCallAt(db, r);
    if (due === null || now() < due) return;
    mutate(async () => {
      snapshot();
      let called = false;
      try { called = autoStep(db, now()); } finally { if (!called) history.pop(); }
      if (called) { await saveGame(); afterCall(); }
    }).catch((e) => console.error('auto call', e));
  }, 250);
  ticker.unref();

  // Dabs are frequent and only matter to the player who made them: saved in batches, never broadcast.
  const dirtyMarks = new Set<string>();
  let marksTimer: ReturnType<typeof setTimeout> | null = null;
  async function flushMarks() {
    marksTimer = null;
    const ids = [...dirtyMarks];
    dirtyMarks.clear();
    await Promise.all(ids.map((rid) => store.saveMarks(rid, db.marks[rid] ?? {}).catch((e) => console.error('save marks', e))));
  }
  function marksChanged(roundId: string) {
    dirtyMarks.add(roundId);
    marksTimer ??= setTimeout(() => { void flushMarks(); }, 1500);
  }

  // ---- app ---------------------------------------------------------------------------------
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);
  // Phones on a busy hall's wifi: send pages and state gzipped. Live streams are left alone (they must not buffer).
  app.use(compression({ filter: (req, res) => !String(res.getHeader('Content-Type') ?? '').includes('event-stream') && !req.path.endsWith('/stream') && compression.filter(req, res) }));
  app.use(express.json({ limit: '200kb' }));

  const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) =>
    (req: Request, res: Response, next: NextFunction) => { fn(req, res).catch(next); };

  function requireAuth(req: Request, res: Response, next: NextFunction) {
    const h = req.get('authorization') ?? '';
    if (auth.verify(h.replace(/^Bearer\s+/i, ''))) return next();
    res.status(401).json({ error: 'Please log in again.' });
  }
  const sse = (res: Response) => res.writeHead(200, {
    'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no',
  });

  app.get('/api/health', (_req, res) => { res.json({ ok: true }); });

  app.post('/api/auth/login', (req, res) => {
    if (!auth.check(req.body?.password)) {
      setTimeout(() => res.status(401).json({ error: 'Wrong password.' }), 400);
      return;
    }
    res.json({ token: auth.issue() });
  });

  // ---- public (TV) ------------------------------------------------------------------------
  app.get('/api/public/state', wrap(async (_req, res) => {
    res.set('Cache-Control', 'no-store').json(await state());
  }));

  app.get('/api/public/stream', wrap(async (req, res) => {
    sse(res);
    res.write(`retry: 2000\nevent: state\ndata: ${JSON.stringify(await state())}\n\n`);
    tvClients.add(res);
    const ping = setInterval(() => res.write(`event: ping\ndata: ${now()}\n\n`), 15_000);
    req.on('close', () => { clearInterval(ping); tvClients.delete(res); });
  }));

  // ---- players' phones: the ticket code in the address is the key -----------------------------
  const byCode = new Map<string, Ticket>(db.tickets.map((t) => [t.code, t]));
  function ticketFor(req: Request): Ticket {
    const t = byCode.get(String(req.params.code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, ''));
    if (!t) throw new RuleError('We do not know that ticket. Check the code and try again.', 404);
    if (t.voided) throw new RuleError('That ticket was cancelled. Ask at the front for a new one.', 410);
    return t;
  }
  const view = async (t: Ticket): Promise<PlayerView> => ({ state: await state(), me: me(t) });

  app.get('/api/play/:code', wrap(async (req, res) => {
    res.set('Cache-Control', 'no-store').json(await view(ticketFor(req)));
  }));

  app.get('/api/play/:code/stream', wrap(async (req, res) => {
    const t = ticketFor(req);
    sse(res);
    res.write(`retry: 2000\nevent: view\ndata: ${JSON.stringify(await view(t))}\n\n`);
    phoneClients.set(res, t.id);
    const ping = setInterval(() => res.write(`event: ping\ndata: ${now()}\n\n`), 15_000);
    req.on('close', () => { clearInterval(ping); phoneClients.delete(res); });
  }));

  app.post('/api/play/:code/join', wrap(async (req, res) => {
    const t = ticketFor(req);
    const name = cleanName(req.body?.name);
    if (name.length < 2) throw new RuleError('Type your name (two letters or more).', 400);
    await mutate(async () => {
      t.name = name;
      t.joinedAt ??= now();
      await store.saveTicket(t);
    });
    namesChanged();
    res.json(await view(t));
  }));

  app.post('/api/play/:code/dab', (req, res, next) => {
    try {
      const t = ticketFor(req);
      const r = currentRound(db);
      const n = Number(req.body?.n);
      if (!r || r.id !== req.body?.roundId || !r.cards[t.id]?.includes(n) || !n) throw new RuleError('That card is not being played now.');
      const marks = new Set((db.marks[r.id] ??= {})[t.id] ?? []);
      if (req.body?.on === false) marks.delete(n); else marks.add(n);
      db.marks[r.id][t.id] = [...marks];
      marksChanged(r.id);
      res.json({ marks: db.marks[r.id][t.id] });
    } catch (e) { next(e); }
  });

  app.post('/api/play/:code/bingo', wrap(async (req, res) => {
    const t = ticketFor(req);
    if ((lockedUntil.get(t.id) ?? 0) > now()) throw new RuleError('Steady on. Wait a few seconds after a false call.', 429);
    const out = await mutate(async () => {
      snapshot();
      const r = claimBingo(db, t.id, now(), rng);
      if (!r.ok || !r.first) history.pop(); // only the bingo that stops the round is a step to undo
      if (r.ok) { await saveGame(); if (r.first) { stopHost(); } announceWinner(); }
      else if (db.meta.phase === 'playing') {
        lockedUntil.set(t.id, now() + 10_000);
        await store.saveMeta(db.meta);
        setCue([db.host.falseCall]);
      }
      return r;
    });
    res.json({ ...out, me: me(t) });
  }));

  // ---- admin -----------------------------------------------------------------------------------
  const api = express.Router();
  api.use(requireAuth);

  const joinBase = (req: Request) =>
    (db.config.publicUrl || opts.publicUrl || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');

  async function adminSongs(): Promise<AdminSong[]> {
    const names = await songNames();
    return Promise.all(db.songs.map(async (s) => {
      const ready = names.has(SONGS_PREFIX + s.fileName);
      return { ...s, ready, url: ready ? await sign(SONGS_PREFIX + s.fileName) : null };
    }));
  }
  function nowCalling(): string | null {
    const r = currentRound(db);
    if (!r?.drawn) return null;
    const n = r.sequence[r.drawn - 1];
    if (r.type !== 'music') return `${n}${CALLS[n] ? ` · ${CALLS[n].name}` : ''}`;
    const s = db.songs.find((x) => x.id === n);
    return s ? `${s.title} · ${s.artist}` : null;
  }
  async function overview(req: Request): Promise<Overview> {
    return {
      config: db.config,
      phase: db.meta.phase,
      joinBase: joinBase(req),
      rounds: sortedRounds(db),
      playlists: PLAYLISTS,
      songs: await adminSongs(),
      players: adminPlayers(db),
      canUndo: history.length > 0,
      nowCalling: nowCalling(),
      state: await state(),
    };
  }
  const phaseArg = (v: unknown): Phase | undefined => (PHASES.includes(v as Phase) ? (v as Phase) : undefined);
  const findTicket = (ticketId: string) => {
    const t = db.tickets.find((x) => x.id === ticketId);
    if (!t) throw new RuleError('Ticket not found.', 404);
    return t;
  };
  const lobbyOnly = (what: string) => {
    if (db.meta.phase !== 'lobby') throw new RuleError(`${what} can only change before the first round starts.`);
  };

  api.get('/admin/overview', wrap(async (req, res) => { res.json(await overview(req)); }));

  // Tickets ------------------------------------------------------------------------------------
  const byClientId = new Map<string, Ticket[]>();
  for (const t of db.tickets) if (t.clientId) byClientId.set(t.clientId, [...(byClientId.get(t.clientId) ?? []), t]);

  api.post('/tickets', wrap(async (req, res) => {
    const count = Math.max(1, Math.min(10, Math.floor(Number(req.body?.count ?? 1)) || 1));
    const clientId = typeof req.body?.clientId === 'string' ? req.body.clientId.slice(0, 64) : null;
    const tickets = await mutate(async () => {
      if (clientId && byClientId.has(clientId)) return byClientId.get(clientId)!;
      if (db.meta.phase !== 'lobby') throw new RuleError('Ticket sales closed when the first round started.');
      const created: Ticket[] = [];
      for (let i = 0; i < count; i++) {
        let code = newCode();
        while (byCode.has(code)) code = newCode();
        const t: Ticket = { id: id(), no: db.meta.nextTicketNo++, code, name: null, joinedAt: null, createdAt: now(), voided: false, clientId };
        byCode.set(code, t);
        created.push(t);
      }
      db.tickets.push(...created);
      if (clientId) byClientId.set(clientId, created);
      await Promise.all([...created.map((t) => store.saveTicket(t)), store.saveMeta(db.meta)]);
      return created;
    });
    res.json({ tickets, price: db.config.ticketPrice, joinBase: joinBase(req) });
  }));

  api.post('/tickets/:id/void', wrap(async (req, res) => {
    await mutate(async () => {
      const t = findTicket(String(req.params.id));
      if (db.meta.phase !== 'lobby') throw new RuleError('Tickets can only be cancelled before the first round starts.');
      t.voided = true;
      await store.saveTicket(t);
    });
    res.json({ ok: true });
  }));

  /** Fix a player's name (a typo, or something Grandma should not see on the TV). */
  api.put('/tickets/:id', wrap(async (req, res) => {
    await mutate(async () => {
      const t = findTicket(String(req.params.id));
      const name = cleanName(req.body?.name);
      t.name = name || null;
      if (name) t.joinedAt ??= now();
      await store.saveTicket(t);
    });
    namesChanged();
    res.json({ ok: true });
  }));

  // Running the night ----------------------------------------------------------------------------
  /** A step of the night: remembered for undo, saved, and announced. */
  async function step<T>(fn: () => T): Promise<T> {
    return mutate(async () => {
      const prev = db.meta.phase;
      snapshot();
      let out: T;
      try { out = fn(); } catch (e) { history.pop(); throw e; }
      await saveGame();
      if (prev !== db.meta.phase) {
        setCue(clipsFor(db.meta.phase, prev));
        if (prev === 'lobby') makeNames(); // sales have closed: everyone who will play has a name
        if (prev === 'lobby' || prev === 'roundEnd') {
          // A new round was dealt: every round's status may have changed.
          await Promise.all(db.rounds.map((r) => store.saveRound(r)));
        }
      }
      return out;
    });
  }

  api.post('/control/advance', wrap(async (req, res) => {
    await step(() => {
      const was = db.meta.phase;
      const drawn = currentRound(db)?.drawn;
      advance(db, now(), rng, phaseArg(req.body?.expect));
      if (was === 'playing' && currentRound(db)?.drawn !== drawn) afterCall();
    });
    res.json({ phase: db.meta.phase });
  }));

  api.post('/control/draw', wrap(async (_req, res) => {
    await step(() => { draw(db, now()); afterCall(); });
    res.json({ ok: true });
  }));

  api.post('/control/auto', wrap(async (req, res) => {
    await mutate(async () => {
      db.meta.auto = req.body?.on === true;
      if (db.meta.auto) db.meta.resumeAt = now() + 2000;
      await store.saveMeta(db.meta);
    });
    res.json({ auto: db.meta.auto });
  }));

  /** Settle a bingo. `winnerId` gives the whole prize to one of several callers (the dance-off winner). */
  api.post('/control/resolve', wrap(async (req, res) => {
    await step(() => resolve(db, now(), typeof req.body?.winnerId === 'string' ? req.body.winnerId : undefined));
    res.json({ phase: db.meta.phase });
  }));

  /** Call bingo for a player who has won and not noticed. */
  api.post('/control/award', wrap(async (req, res) => {
    await step(() => award(db, String(req.body?.ticketId ?? ''), now()));
    announceWinner();
    res.json({ phase: db.meta.phase });
  }));

  api.post('/control/undo', wrap(async (_req, res) => {
    await mutate(async () => {
      const last = history.pop();
      if (!last) throw new RuleError('Nothing to undo.');
      const saved = JSON.parse(last) as Pick<DB, 'meta' | 'rounds'>;
      // Tickets sold since stay sold; only the position of the night goes back.
      db.meta = { ...saved.meta, nextTicketNo: db.meta.nextTicketNo, auto: false, flash: null };
      db.rounds = saved.rounds;
      setCue([]);
      await Promise.all([store.saveMeta(db.meta), ...db.rounds.map((r) => store.saveRound(r))]);
    });
    res.json({ phase: db.meta.phase });
  }));

  api.post('/control/announce', wrap(async (req, res) => {
    const action = req.body?.action;
    if (action !== 'replay' && action !== 'stop') throw new RuleError('Unknown announcement action.', 400);
    if (!db.host.enabled) throw new RuleError('The Virtual Host is switched off. Turn it on in the Host tab.');
    await mutate(async () => setCue(action === 'replay' ? clipsFor(db.meta.phase, null) : []));
    res.json({ ok: true });
  }));

  // Virtual Host setup ---------------------------------------------------------------------------
  const WIN_LABEL: Record<WinKind, string> = { line: 'One line', twoLines: 'Two lines', house: 'Full house', tie: 'Several winners (dance-off)' };
  type Target = { clip: Clip; save: () => Promise<void>; draft: () => string; group: string; label: string };
  function targets(): [string, Target][] {
    const out: [string, Target][] = [];
    const rounds = sortedRounds(db);
    const saveHost = () => store.saveHost(db.host);
    out.push(['welcome', { clip: db.host.welcome, save: saveHost, draft: () => draftWelcome(db.config, rounds), group: 'The night', label: 'Welcome (as the first round is dealt)' }]);
    for (const r of rounds) {
      r.host ??= { intro: emptyClip() };
      out.push([`${r.id}:intro`, {
        clip: r.host.intro, save: () => store.saveRound(r), draft: () => draftRoundIntro(r, rounds.length, db.config.clipSec),
        group: 'The night', label: `Round ${r.order}: ${r.name}`,
      }]);
    }
    out.push(['finale', { clip: db.host.finale, save: saveHost, draft: () => draftFinale(db.config), group: 'The night', label: 'Goodnight (after the last round)' }]);
    out.push(['false', { clip: db.host.falseCall, save: saveHost, draft: draftFalseCall, group: 'The night', label: 'False call' }]);
    const wins = (db.host.winners ??= {});
    for (const k of WIN_KINDS) {
      out.push([`win:${k}`, { clip: (wins[k] ??= emptyClip()), save: saveHost, draft: () => draftWinner(k), group: 'Winners', label: WIN_LABEL[k] }]);
    }
    for (let n = 1; n <= 90; n++) {
      const clip = (db.host.calls[String(n)] ??= emptyClip());
      out.push([`call:${n}`, { clip, save: saveHost, draft: () => draftCall(n), group: 'Number calls', label: `Number ${n}` }]);
    }
    return out;
  }
  function findTarget(key: unknown): Target {
    const t = targets().find(([k]) => k === key);
    if (!t) throw new RuleError('Announcement not found.', 404);
    return t[1];
  }
  async function hostItem(key: string, t: Target): Promise<HostItem> {
    return {
      target: key, group: t.group, label: t.label, text: t.clip.text,
      status: clipStatus(t.clip, db.host),
      url: await sign(t.clip.audio?.path),
      avatar: avatarStatus(t.clip),
      videoUrl: await sign(t.clip.avatar?.path),
    };
  }
  async function hostView(): Promise<HostView> {
    const h = db.host;
    return {
      hasKey: !!db.secrets.elevenLabsKey, enabled: h.enabled, live: h.live, voiceId: h.voiceId, voiceName: h.voiceName,
      modelId: h.modelId, models: MODELS,
      avatarImageUrl: await sign(h.avatarImage),
      names: (() => {
        const named = db.tickets.filter((t) => !t.voided && t.name);
        return { ready: named.filter(nameReady).length, total: named.length, busy: names.busy, error: names.error };
      })(),
      items: await Promise.all(targets().map(([k, t]) => hostItem(k, t))),
    };
  }
  const needKey = () => {
    if (!db.secrets.elevenLabsKey) throw new RuleError('Add your ElevenLabs API key first.', 400);
    return db.secrets.elevenLabsKey;
  };
  const removeOwn = async (objectPath: string) => { if (/^(audio|avatar)\//.test(objectPath)) await media.remove(objectPath); };

  api.get('/admin/host', wrap(async (_req, res) => {
    // Draft empty scripts, and keep untouched drafts up to date (round names, prizes, clip length).
    await mutate(async () => {
      const saves = new Set<() => Promise<void>>();
      const all = targets();
      const perRound = new Map<Target, () => Promise<void>>();
      for (const [, t] of all) {
        if (t.clip.auto || !t.clip.text.trim()) {
          const d = t.draft();
          if (d !== t.clip.text || !t.clip.auto) { t.clip.text = d; t.clip.auto = true; perRound.set(t, t.save); }
        }
      }
      // Ninety number calls share one save.
      const hostSave = all[0][1].save;
      for (const [t, save] of perRound) saves.add(t.group === 'Number calls' ? hostSave : save);
      await Promise.all([...saves].map((f) => f()));
    });
    res.json(await hostView());
  }));

  api.put('/admin/host', wrap(async (req, res) => {
    const b = req.body ?? {};
    if (typeof b.apiKey === 'string') {
      const key = b.apiKey.trim();
      if (key) await checkKey(key);
      await mutate(async () => { db.secrets.elevenLabsKey = key || null; await store.saveSecrets(db.secrets); });
    }
    await mutate(async () => {
      const h = db.host;
      if (typeof b.enabled === 'boolean') {
        h.enabled = b.enabled;
        if (!h.enabled) cue = null;
      }
      if (typeof b.live === 'boolean') h.live = b.live;
      if (typeof b.voiceId === 'string' && b.voiceId) {
        h.voiceId = b.voiceId.slice(0, 64);
        h.voiceName = typeof b.voiceName === 'string' ? b.voiceName.slice(0, 80) : null;
      }
      if (typeof b.modelId === 'string' && MODELS.some((m) => m.id === b.modelId)) h.modelId = b.modelId;
      await store.saveHost(h);
    });
    namesChanged();
    res.json(await hostView());
  }));

  /** Make (or remake) the players' name clips now, without waiting for the first round. */
  api.post('/admin/host/names', wrap(async (_req, res) => {
    needKey();
    if (!db.host.voiceId) throw new RuleError('Choose a voice first.', 400);
    if (!db.host.enabled || !db.host.live) throw new RuleError('Turn on the Virtual Host and "Announce winners by name" first.', 400);
    makeNames();
    res.json(await hostView());
  }));

  api.get('/admin/host/voices', wrap(async (req, res) => {
    res.json(await listVoices(needKey(), req.query.all === '1'));
  }));

  api.put('/admin/host/script', wrap(async (req, res) => {
    const key = String(req.body?.target ?? '');
    const item = await mutate(async () => {
      const t = findTarget(key);
      const redraft = req.body?.redraft === true;
      t.clip.text = redraft ? t.draft() : String(req.body?.text ?? '').slice(0, 4000);
      t.clip.auto = redraft;
      await t.save();
      return hostItem(key, t);
    });
    res.json(item);
  }));

  /** Swaps in new audio for an announcement; the old audio and its video (which no longer matches) go. */
  async function setAudio(key: string, objectPath: string, text: string | null) {
    return mutate(async () => {
      const t = findTarget(key);
      const old = t.clip.audio;
      const oldAvatar = t.clip.avatar;
      t.clip.audio = { path: objectPath, text: text ?? t.clip.text, voiceId: db.host.voiceId ?? 'uploaded', modelId: db.host.modelId, at: now() };
      t.clip.avatar = null;
      await t.save();
      if (old) await removeOwn(old.path).catch(() => undefined);
      if (oldAvatar) await removeOwn(oldAvatar.path).catch(() => undefined);
      return hostItem(key, t);
    });
  }

  api.post('/admin/host/generate', wrap(async (req, res) => {
    const key = String(req.body?.target ?? '');
    const apiKey = needKey();
    const { voiceId, modelId } = db.host;
    if (!voiceId) throw new RuleError('Choose a voice first.', 400);
    const clipText = findTarget(key).clip.text;
    if (!clipText.trim()) throw new RuleError('This announcement has no script yet.', 400);
    const audio = await speak(apiKey, voiceId, modelId, clipText.trim());
    const objectPath = `audio/${key.replace(/[^a-z0-9]+/gi, '-')}-${now()}.mp3`;
    await media.putObject(objectPath, audio, 'audio/mpeg');
    res.json(await setAudio(key, objectPath, clipText));
  }));

  /** Upload ready-made voice audio for an announcement (body: MP3 bytes) in place of generating it. */
  api.put('/admin/host/audio/:target', express.raw({ type: () => true, limit: '10mb' }), wrap(async (req, res) => {
    const key = String(req.params.target);
    findTarget(key);
    const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (data.length < 1000 || !isMp3(data)) throw new RuleError('That file is not an MP3.', 400);
    const objectPath = `audio/${key.replace(/[^a-z0-9]+/gi, '-')}-${now()}.mp3`;
    await media.putObject(objectPath, data, 'audio/mpeg');
    res.json(await setAudio(key, objectPath, null));
  }));

  // Avatar videos: lip-synced clips of the host, made outside the app (e.g. HeyGen in ElevenLabs).
  const AVATAR_MAX = 30 * 1024 * 1024;
  api.post('/admin/host/avatar/:target', express.raw({ type: () => true, limit: AVATAR_MAX }), wrap(async (req, res) => {
    const key = String(req.params.target);
    const audioAt = findTarget(key).clip.audio?.at;
    if (!audioAt) throw new RuleError('Make the voice audio for this announcement first: the video must lip-sync to it.', 400);
    const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (data.length < 1000) throw new RuleError('The video must be under 30 MB.', 400);
    // MP4 carries an 'ftyp' box near the start; WebM (which can be transparent) starts with the EBML magic.
    const kind = data.subarray(4, 8).toString('latin1') === 'ftyp' ? 'mp4'
      : data.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) ? 'webm' : null;
    if (!kind) throw new RuleError('That file is not an MP4 or WebM video.', 400);
    const objectPath = `avatar/${key.replace(/[^a-z0-9]+/gi, '-')}-${now()}.${kind}`;
    await media.putObject(objectPath, data, `video/${kind}`);
    const item = await mutate(async () => {
      const t = findTarget(key);
      if (t.clip.audio?.at !== audioAt) {
        await removeOwn(objectPath).catch(() => undefined);
        throw new RuleError('The voice for this announcement changed while uploading. Make the video again.', 409);
      }
      const old = t.clip.avatar;
      t.clip.avatar = { path: objectPath, audioAt, at: now() };
      await t.save();
      if (old) await removeOwn(old.path).catch(() => undefined);
      return hostItem(key, t);
    });
    res.json(item);
  }));

  api.delete('/admin/host/avatar/:target', wrap(async (req, res) => {
    const key = String(req.params.target);
    const item = await mutate(async () => {
      const t = findTarget(key);
      const old = t.clip.avatar;
      t.clip.avatar = null;
      await t.save();
      if (old) await removeOwn(old.path).catch(() => undefined);
      return hostItem(key, t);
    });
    res.json(item);
  }));

  /** The host's picture (body: PNG/JPEG bytes). Shown in the admin as the source for avatar videos. */
  api.put('/admin/host/avatar-image', express.raw({ type: ['image/png', 'image/jpeg', 'image/webp'], limit: '15mb' }), wrap(async (req, res) => {
    const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (data.length < 100) throw new RuleError('Upload a PNG or JPEG picture.', 400);
    const type = String(req.get('content-type'));
    const ext = type.includes('png') ? 'png' : type.includes('webp') ? 'webp' : 'jpg';
    const objectPath = `avatar/host-picture-${now()}.${ext}`;
    await media.putObject(objectPath, data, type);
    await mutate(async () => {
      const old = db.host.avatarImage;
      db.host.avatarImage = objectPath;
      await store.saveHost(db.host);
      if (old) await removeOwn(old).catch(() => undefined);
    });
    res.json(await hostView());
  }));

  // Setup --------------------------------------------------------------------------------------
  api.put('/admin/config', wrap(async (req, res) => {
    const b = req.body ?? {};
    await mutate(async () => {
      const c = db.config;
      if (typeof b.title === 'string') c.title = b.title.trim().slice(0, 40) || 'Bongo Bingo';
      if (b.ticketPrice !== undefined) {
        const s = Math.round(Number(b.ticketPrice));
        if (!(s >= 0 && s <= 100_00)) throw new RuleError('The ticket price must be between £0 and £100.', 400);
        if (db.tickets.length && s !== c.ticketPrice) throw new RuleError('The price can only change before any tickets are sold.');
        c.ticketPrice = s;
      }
      if (b.charityPct !== undefined) {
        const p = Number(b.charityPct);
        if (!(p >= 0 && p <= 100)) throw new RuleError('Charity % must be 0–100.', 400);
        c.charityPct = p;
      }
      if (b.roundTo !== undefined) {
        const r = Math.round(Number(b.roundTo));
        if (![1, 10, 50, 100, 500].includes(r)) throw new RuleError('Round to must be 1p, 10p, 50p, £1 or £5.', 400);
        c.roundTo = r;
      }
      if (b.clipSec !== undefined) {
        const s = Math.round(Number(b.clipSec));
        if (!(s >= 5 && s <= 60)) throw new RuleError('Song clips must be 5 to 60 seconds.', 400);
        c.clipSec = s;
      }
      if (typeof b.publicUrl === 'string') {
        const u = b.publicUrl.trim().replace(/\/+$/, '');
        if (u && !/^https?:\/\/[^\s/]+$/i.test(u)) throw new RuleError('The address should look like https://bingo.example.com', 400);
        c.publicUrl = u;
      }
      if (typeof b.speakCalls === 'boolean') c.speakCalls = b.speakCalls;
      await store.saveConfig(c);
    });
    res.json(db.config);
  }));

  api.put('/admin/rounds', wrap(async (req, res) => {
    await mutate(async () => {
      lobbyOnly('Rounds');
      const next = cleanRounds(req.body?.rounds, db, id);
      for (const old of db.rounds) {
        if (next.some((r) => r.id === old.id)) continue;
        const c = old.host?.intro;
        if (c?.audio) await removeOwn(c.audio.path).catch(() => undefined);
        if (c?.avatar) await removeOwn(c.avatar.path).catch(() => undefined);
      }
      db.rounds = next;
      await store.replaceRounds(db.rounds);
    });
    res.json({ rounds: sortedRounds(db) });
  }));

  // Songs --------------------------------------------------------------------------------------
  const findSong = (songId: string) => {
    const s = db.songs.find((x) => x.id === Number(songId));
    if (!s) throw new RuleError('Song not found.', 404);
    return s;
  };
  const songBody = (b: Record<string, unknown>) => ({
    title: String(b.title ?? '').trim().slice(0, 80),
    artist: String(b.artist ?? '').trim().slice(0, 80),
  });

  api.post('/admin/songs', wrap(async (req, res) => {
    await mutate(async () => {
      lobbyOnly('The playlists');
      const { title, artist } = songBody(req.body ?? {});
      const list = String(req.body?.list ?? '');
      if (!title) throw new RuleError('Give the song a title.', 400);
      if (!PLAYLISTS.some((p) => p.key === list)) throw new RuleError('Unknown playlist.', 400);
      if (db.songs.filter((s) => s.list === list).length >= 60) throw new RuleError('A playlist holds 60 songs at most.', 400);
      const fileName = fileNameFor(title, artist || 'Unknown');
      if (db.songs.some((s) => s.fileName === fileName)) throw new RuleError('That song is already in a playlist.');
      db.songs.push({ id: db.songs.reduce((m, s) => Math.max(m, s.id), 0) + 1, list, title, artist, fileName, start: 0 });
      await store.saveSongs(db.songs);
    });
    res.status(201).json({ songs: await adminSongs() });
  }));

  api.put('/admin/songs/:id', wrap(async (req, res) => {
    await mutate(async () => {
      const s = findSong(String(req.params.id));
      const b = req.body ?? {};
      if (b.start !== undefined) {
        const v = Math.round(Number(b.start));
        if (!(v >= 0 && v <= 600)) throw new RuleError('The start must be 0 to 600 seconds.', 400);
        s.start = v;
      }
      // The file keeps its name, so a song can be renamed without uploading it again.
      if (typeof b.title === 'string' && b.title.trim()) s.title = b.title.trim().slice(0, 80);
      if (typeof b.artist === 'string') s.artist = b.artist.trim().slice(0, 80);
      await store.saveSongs(db.songs);
    });
    res.json({ songs: await adminSongs() });
  }));

  api.delete('/admin/songs/:id', wrap(async (req, res) => {
    await mutate(async () => {
      lobbyOnly('The playlists');
      const s = findSong(String(req.params.id));
      db.songs = db.songs.filter((x) => x.id !== s.id);
      await store.saveSongs(db.songs);
    });
    res.json({ songs: await adminSongs() });
  }));

  /** Upload a song's MP3 (body: the file). It is stored under the song's own file name. */
  api.put('/admin/songs/:id/file', express.raw({ type: () => true, limit: '25mb' }), wrap(async (req, res) => {
    const s = findSong(String(req.params.id));
    const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (data.length < 1000 || !isMp3(data)) throw new RuleError('That file is not an MP3.', 400);
    await media.putObject(SONGS_PREFIX + s.fileName, data, 'audio/mpeg');
    songFiles = null;
    res.json({ songs: await adminSongs() });
  }));

  api.delete('/admin/songs/:id/file', wrap(async (req, res) => {
    const s = findSong(String(req.params.id));
    await media.remove(SONGS_PREFIX + s.fileName);
    songFiles = null;
    res.json({ songs: await adminSongs() });
  }));

  api.post('/admin/songs/refresh', wrap(async (_req, res) => {
    songFiles = null;
    res.json({ songs: await adminSongs() });
  }));

  api.post('/admin/reset', wrap(async (req, res) => {
    if (req.body?.confirm !== 'RESET') throw new RuleError('Type RESET to confirm.', 400);
    await mutate(async () => {
      const clips = db.tickets.flatMap((t) => (t.nameAudio ? [t.nameAudio.path] : []));
      void Promise.all(clips.map((p) => media.remove(p).catch(() => undefined)));
      db.tickets = [];
      db.marks = {};
      byCode.clear();
      byClientId.clear();
      lockedUntil.clear();
      history.length = 0;
      for (const r of db.rounds as Round[]) {
        Object.assign(r, { status: 'pending', sequence: [], drawn: 0, callAt: null, stage: 0, cards: {}, claim: null, wins: [] });
      }
      db.meta = { phase: 'lobby', currentRoundId: null, startedAt: null, nextTicketNo: 1, auto: true, resumeAt: null, flash: null };
      cue = null;
      await Promise.all([store.deleteAllTickets(), store.deleteAllMarks()]);
      await Promise.all([store.saveMeta(db.meta), ...db.rounds.map((r) => store.saveRound(r))]);
    });
    res.json({ ok: true });
  }));

  /** Does Bingo have the sound it needs for the rounds still to come? */
  async function soundCheck(): Promise<Pick<NightCheck, 'songs' | 'calls'>> {
    const look = (prefix: string) => media.list(prefix).then((l) => new Set(l)).catch((e) => { console.error('sound check', e); return null; });
    const [songs, audio] = await Promise.all([look(SONGS_PREFIX), look('audio/')]);
    const rounds = db.rounds.filter((r) => r.status !== 'done');
    const lists = new Set(rounds.filter((r) => r.type === 'music').map((r) => r.list));
    const wanted = db.songs.filter((s) => lists.has(s.list));
    const top = rounds.some((r) => r.type === 'classic') ? 90 : rounds.some((r) => r.type === 'speed') ? 30 : 0;
    const numbers = Array.from({ length: top }, (_, i) => i + 1);
    return {
      songs: {
        needed: wanted.length, error: !songs,
        missing: songs ? wanted.filter((s) => !songs.has(SONGS_PREFIX + s.fileName)).map((s) => `${s.title} · ${s.artist}`) : [],
      },
      calls: {
        hostOn: db.host.enabled, needed: numbers.length, error: !audio,
        missing: db.host.enabled && audio ? numbers.filter((n) => { const a = db.host.calls[String(n)]?.audio; return !a || !audio.has(a.path); }) : [],
      },
    };
  }

  mountNight(app, api, { db, store, now, mutate, wrap, sse, soundCheck, fetch: opts.fetch });
  mountJukebox(app, api, { db, store, media, now, rng, mutate, wrap, sse });

  app.use('/api', api);

  if (media instanceof LocalMediaStore) {
    app.use('/media', (req, res, next) => {
      try { res.sendFile(media.filePath(decodeURIComponent(req.path.slice(1)))); } catch { next(); }
    });
  }

  // ---- web app ------------------------------------------------------------------------------
  if (opts.webDir && existsSync(opts.webDir)) {
    const web = opts.webDir;
    app.use(express.static(web, { index: false, maxAge: '1h', setHeaders(res, p) {
      if (p.includes(`${path.sep}assets${path.sep}`)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    } }));
    const page = (name: string) => (_req: Request, res: Response) => {
      res.set('Cache-Control', 'no-cache').sendFile(path.join(web, name, 'index.html'));
    };
    app.get(['/display', '/display/'], page('display'));
    // The night and the jukebox have addresses of their own (night.<domain>, jukebox.<domain>): there the TV page
    // is the front page and /admin is its control panel.
    const own = (req: Request) => (['night', 'jukebox'] as const).find((n) => req.hostname.startsWith(`${n}.`));
    const either = (sub: string, usual: string) => (req: Request, res: Response) => {
      const o = own(req);
      page(o ? path.join(o, sub) : usual)(req, res);
    };
    app.get(['/admin', '/admin/'], either('admin', 'admin'));
    app.get(['/night', '/night/'], page('night'));
    app.get(['/night/admin', '/night/admin/'], page(path.join('night', 'admin')));
    app.get(['/jukebox', '/jukebox/'], page('jukebox'));
    app.get(['/jukebox/admin', '/jukebox/admin/'], page(path.join('jukebox', 'admin')));
    app.get(['/jukebox/pick', '/jukebox/pick/'], page(path.join('jukebox', 'pick')));
    app.get(['/pick', '/pick/'], (req, res, next) => { if (own(req) === 'jukebox') page(path.join('jukebox', 'pick'))(req, res); else next(); });
    app.get(['/t/:code', '/play', '/play/'], page('play'));
    app.get('/', either('.', '.'));
  }

  app.use('/api', (_req, res) => { res.status(404).json({ error: 'Not found.' }); });
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof RuleError) { res.status(err.status).json({ error: err.message }); return; }
    const status = (err as { status?: number })?.status;
    if (status === 413) { res.status(413).json({ error: 'That file is too big.' }); return; }
    console.error(err);
    res.status(500).json({ error: 'Something went wrong. Try again.' });
  });

  return {
    app, db,
    close: async () => {
      clearInterval(ticker);
      if (revealTimer) clearTimeout(revealTimer);
      if (marksTimer) { clearTimeout(marksTimer); await flushMarks(); }
      for (const c of tvClients) c.end();
      for (const c of phoneClients.keys()) c.end();
    },
  };
}
