// The night: which game the one main screen is showing, and the schedule it shows in between.
import type { Request, RequestHandler, Response, Router } from 'express';
import type { Night, NightApp, NightCheck, NightItem, NightState } from '../shared/types.ts';
import { JUKEBOX_APP, RuleError, type DB } from './engine.ts';
import type { Store } from './store/types.ts';

interface Deps {
  db: DB;
  store: Store;
  now: () => number;
  /** Runs one change at a time. */
  mutate<T>(fn: () => Promise<T> | T): Promise<T>;
  wrap(fn: (req: Request, res: Response) => Promise<unknown>): RequestHandler;
  sse(res: Response): void;
  soundCheck(): Promise<Pick<NightCheck, 'songs' | 'calls'>>;
  fetch?: typeof fetch;
}

/** How often every game is visited while the main screen is open. A game left alone falls asleep after about 15 minutes. */
const VISIT_EVERY = 4 * 60_000;

const text = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
/** Only ordinary web addresses: this is put in an iframe on the TV. */
function address(v: unknown): string {
  const s = String(v ?? '').trim().slice(0, 300);
  if (!s) return '';
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error();
    return u.toString();
  } catch { throw new RuleError(`"${s.slice(0, 60)}" is not a web address. It should start with https://`, 400); }
}

/** Public routes go on `app`, admin ones on `api` (already behind the password). */
export function mountNight(app: Router, api: Router, { db, store, now, mutate, wrap, sse, soundCheck, fetch: doFetch = fetch }: Deps) {
  const clients = new Set<Response>();
  const state = (): NightState => ({ ...db.night, serverTime: now() });
  const push = () => {
    const payload = JSON.stringify(state());
    for (const res of clients) res.write(`event: night\ndata: ${payload}\n\n`);
  };
  // A night saved before the jukebox existed gets it added, once.
  // (The mark is only ever written here: a saved night is laid over the defaults when loaded, so a default mark would hide the need.)
  if ((db.night.v ?? 1) < 3) {
    if (!db.night.apps.some((a) => a.key === 'jukebox')) db.night.apps.push({ ...JUKEBOX_APP });
    db.night.v = 3;
    void store.saveNight(db.night).catch(() => undefined);
  }
  const change = (fn: (n: Night) => void) => mutate(async () => { fn(db.night); await store.saveNight(db.night); }).then(push);

  /** Opens a game's TV page, as the TV would. A sleeping game takes a few seconds to answer, and is then awake. */
  async function visit(url: string): Promise<{ ok: boolean; ms: number; error: string | null }> {
    const from = Date.now();
    try {
      const r = await doFetch(url, { signal: AbortSignal.timeout(20_000) });
      await r.body?.cancel();
      return { ok: r.ok, ms: Date.now() - from, error: r.ok ? null : `It answered with an error (${r.status}).` };
    } catch (e) {
      const slow = (e as Error).name === 'TimeoutError';
      return { ok: false, ms: Date.now() - from, error: slow ? 'It did not answer within 20 seconds.' : 'It could not be reached.' };
    }
  }
  // While a screen or the host panel is open, no game is left to fall asleep: switching to it is then instant.
  let visited = -Infinity;
  let rounds: ReturnType<typeof setInterval> | null = null;
  function keepWarm() {
    if (now() - visited < VISIT_EVERY - 5000) return;
    visited = now();
    const byOrigin = new Map(db.night.apps.map((a) => [new URL(a.display).origin, a.display]));
    for (const url of byOrigin.values()) void visit(url).then((v) => { if (!v.ok) console.warn('keep warm', url, v.error); });
  }

  app.get('/api/night/state', (_req, res) => { res.set('Cache-Control', 'no-store').json(state()); });
  app.get('/api/night/stream', (req, res) => {
    sse(res);
    res.write(`retry: 2000\nevent: night\ndata: ${JSON.stringify(state())}\n\n`);
    clients.add(res);
    keepWarm();
    if (!rounds) { rounds = setInterval(keepWarm, VISIT_EVERY); rounds.unref(); }
    const ping = setInterval(() => res.write(`event: ping\ndata: ${now()}\n\n`), 15_000);
    req.on('close', () => {
      clearInterval(ping);
      clients.delete(res);
      if (!clients.size && rounds) { clearInterval(rounds); rounds = null; }
    });
  });

  /** Before the show: is every game up, and does Bingo have all its songs and number calls? */
  api.get('/night/check', wrap(async (_req, res) => {
    const [apps, sound] = await Promise.all([
      Promise.all(db.night.apps.map(async ({ key, name, emoji, display }) => ({ key, name, emoji, ...await visit(display) }))),
      soundCheck(),
    ]);
    const out: NightCheck = { at: now(), apps, ...sound };
    res.set('Cache-Control', 'no-store').json(out);
  }));

  /** Put a game (or "home", the schedule) on the TV. `itemId` marks where the night has got to. */
  api.post('/night/show', wrap(async (req, res) => {
    const showing = String(req.body?.showing ?? '');
    const itemId = typeof req.body?.itemId === 'string' ? req.body.itemId : undefined;
    await change((n) => {
      if (showing !== 'home' && !n.apps.some((a) => a.key === showing)) throw new RuleError('That game is not set up.', 404);
      if (itemId !== undefined && !n.schedule.some((i) => i.id === itemId)) throw new RuleError('That schedule line has gone.', 404);
      n.showing = showing;
      if (itemId !== undefined) n.currentItem = itemId;
      n.seq += 1;
      n.changedAt = now();
    });
    res.json(state());
  }));

  /** Mark how far through the schedule the night is, without touching the TV (null = not started). */
  api.post('/night/progress', wrap(async (req, res) => {
    const itemId = req.body?.itemId === null ? null : String(req.body?.itemId ?? '');
    await change((n) => {
      if (itemId !== null && !n.schedule.some((i) => i.id === itemId)) throw new RuleError('That schedule line has gone.', 404);
      n.currentItem = itemId;
    });
    res.json(state());
  }));

  /** Edit the title, the schedule and where each game lives. */
  api.put('/night', wrap(async (req, res) => {
    const b = req.body ?? {};
    await change((n) => {
      let apps = n.apps;
      if (Array.isArray(b.apps)) {
        apps = (b.apps as Partial<NightApp>[]).slice(0, 12).map((a) => ({
          key: text(a.key, 24).toLowerCase().replace(/[^a-z0-9-]/g, ''),
          name: text(a.name, 40), emoji: text(a.emoji, 8), display: address(a.display), admin: address(a.admin),
        }));
        if (apps.some((a) => !a.key || a.key === 'home' || !a.name || !a.display)) throw new RuleError('Every game needs a name and a TV address.', 400);
        if (new Set(apps.map((a) => a.key)).size !== apps.length) throw new RuleError('Two games have the same key.', 400);
      }
      let schedule = n.schedule;
      if (Array.isArray(b.schedule)) {
        schedule = (b.schedule as Partial<NightItem>[]).slice(0, 30).map((i, idx) => ({
          id: text(i.id, 24) || `n${now().toString(36)}${idx}`,
          time: text(i.time, 12), title: text(i.title, 60), note: text(i.note, 120),
          app: i.app && apps.some((a) => a.key === i.app) ? String(i.app) : null,
        }));
        if (schedule.some((i) => !i.title)) throw new RuleError('Every schedule line needs a title.', 400);
        if (new Set(schedule.map((i) => i.id)).size !== schedule.length) throw new RuleError('Two schedule lines clash. Reload and try again.', 400);
      }
      if (typeof b.title === 'string') n.title = text(b.title, 60) || n.title;
      if (typeof b.subtitle === 'string') n.subtitle = text(b.subtitle, 100);
      n.apps = apps;
      n.schedule = schedule;
      if (n.showing !== 'home' && !apps.some((a) => a.key === n.showing)) { n.showing = 'home'; n.seq += 1; n.changedAt = now(); }
      if (n.currentItem && !schedule.some((i) => i.id === n.currentItem)) n.currentItem = null;
    });
    res.json(state());
  }));
}
