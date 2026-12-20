// Pure Bongo Bingo logic: dealing cards, calling, checking claims, splitting the pot. No I/O here.
import { CLASSIC_BALLS, dealCard, SHAPE, shuffle, SPEED_BALLS, toGo, type Rng } from '../shared/cards.ts';
import { BOOBY_PRIZES, CALLS, FORFEITS, MOMENT_SECONDS, MOMENTS } from '../shared/fun.ts';
import { defaultSongs, PLAYLISTS } from '../shared/songs.ts';
import type {
  AdminPlayer, CallView, Clip, Config, HostSettings, Me, Meta, Phase, Prize, PrizeKind, PrizeView, PublicRound,
  PublicState, Round, RoundSummary, RoundType, Song, Ticket,
} from '../shared/types.ts';
import { PRIZE_ORDER } from '../shared/types.ts';

export interface DB {
  config: Config;
  meta: Meta;
  rounds: Round[];
  tickets: Ticket[];
  songs: Song[];
  /** What each player has dabbed: round id -> ticket id -> cells. */
  marks: Record<string, Record<string, number[]>>;
  host: HostSettings;
  secrets: Secrets;
}
export interface Secrets { elevenLabsKey: string | null }

export class RuleError extends Error {
  status: number;
  constructor(message: string, status = 409) {
    super(message);
    this.status = status;
  }
}

export const DEFAULT_MODEL = 'eleven_v4';
export const emptyClip = (): Clip => ({ text: '', audio: null });
export function defaultHost(): HostSettings {
  return {
    enabled: false, voiceId: null, voiceName: null, modelId: DEFAULT_MODEL, live: true,
    welcome: emptyClip(), finale: emptyClip(), falseCall: emptyClip(), calls: {},
  };
}

export const DEFAULT_CONFIG: Config = {
  title: 'Bongo Bingo',
  ticketPrice: 200,
  charityPct: 0,
  roundTo: 100,
  clipSec: 20,
  publicUrl: '',
  moments: true,
  speakCalls: true,
};

const prize = (kind: PrizeKind, share: number, bonus = ''): Prize => ({ kind, share, bonus });
function blankRound(id: string, order: number, name: string, type: RoundType, list: string, prizes: Prize[], pace: number): Round {
  return {
    id, order, name, type, list, prizes, pace, status: 'pending',
    sequence: [], drawn: 0, callAt: null, stage: 0, cards: {}, claim: null, wins: [], momentAt: [],
  };
}
/** The night as it ships: two music rounds, a classic round and a quick finale. Shares add up to 100. */
export function defaultRounds(): Round[] {
  return [
    blankRound('r1', 1, 'Christmas Crackers', 'music', 'christmas', [prize('line', 5, BOOBY_PRIZES[0]), prize('house', 15)], 5),
    blankRound('r2', 2, 'Eyes Down, Antlers Up', 'classic', '', [prize('line', 5, BOOBY_PRIZES[1]), prize('twoLines', 8), prize('house', 17)], 8),
    blankRound('r3', 3, 'Kitchen Disco', 'music', 'party', [prize('line', 5, BOOBY_PRIZES[2]), prize('house', 15)], 5),
    blankRound('r4', 4, 'The Rave Round', 'speed', '', [prize('house', 30)], 5),
  ];
}

export function emptyDB(): DB {
  return {
    config: { ...DEFAULT_CONFIG },
    meta: { phase: 'lobby', currentRoundId: null, startedAt: null, nextTicketNo: 1, auto: true, resumeAt: null, moment: null, flash: null },
    rounds: defaultRounds(),
    tickets: [],
    songs: defaultSongs(),
    marks: {},
    host: defaultHost(),
    secrets: { elevenLabsKey: null },
  };
}

// ---- lookups -------------------------------------------------------------------------------------
export const sortedRounds = (db: DB): Round[] => [...db.rounds].sort((a, b) => a.order - b.order);
export const currentRound = (db: DB): Round | null => db.rounds.find((r) => r.id === db.meta.currentRoundId) ?? null;
export const liveTickets = (db: DB): Ticket[] => db.tickets.filter((t) => !t.voided);
export const playerName = (t: Ticket | undefined): string => t?.name?.trim() || (t ? `Ticket ${t.no}` : 'Somebody');
export const songsIn = (db: DB, list: string): Song[] => db.songs.filter((s) => s.list === list);
export const calledSet = (r: Round): Set<number> => new Set(r.sequence.slice(0, r.drawn));
export const stageKind = (r: Round): PrizeKind | null => r.prizes[r.stage]?.kind ?? null;

export function poolFor(db: DB, r: Round): number[] {
  if (r.type === 'music') return songsIn(db, r.list).map((s) => s.id);
  const n = r.type === 'classic' ? CLASSIC_BALLS : SPEED_BALLS;
  return Array.from({ length: n }, (_, i) => i + 1);
}

// ---- money ---------------------------------------------------------------------------------------
export function pot(db: DB) {
  const gross = liveTickets(db).length * db.config.ticketPrice;
  const charity = Math.round((gross * db.config.charityPct) / 100);
  return { gross, charity, prizes: gross - charity };
}

/** What each prize is worth: the pot split by share, rounded down, with the leftovers on the last prize. */
export function prizeAmounts(db: DB): Map<string, number[]> {
  const rounds = sortedRounds(db);
  const total = rounds.reduce((a, r) => a + r.prizes.reduce((b, p) => b + p.share, 0), 0);
  const money = pot(db).prizes;
  const step = db.config.roundTo;
  const out = new Map<string, number[]>();
  let given = 0;
  for (const r of rounds) {
    const amounts = r.prizes.map((p) => (total > 0 ? Math.floor((money * p.share) / total / step) * step : 0));
    given += amounts.reduce((a, b) => a + b, 0);
    out.set(r.id, amounts);
  }
  const last = rounds[rounds.length - 1];
  if (last?.prizes.length) out.get(last.id)![last.prizes.length - 1] += money - given;
  return out;
}

// ---- setting up rounds ---------------------------------------------------------------------------
const TYPES: RoundType[] = ['music', 'classic', 'speed'];

/** Checks a round list sent by admin. Play state always starts clean: rounds only change in the lobby. */
export function cleanRounds(input: unknown, db: DB, newId: () => string): Round[] {
  if (!Array.isArray(input) || !input.length) throw new RuleError('There must be at least one round.', 400);
  if (input.length > 8) throw new RuleError('Eight rounds is the most a night can have.', 400);
  const seen = new Set<string>();
  return input.map((raw, i) => {
    const b = (raw ?? {}) as Record<string, unknown>;
    const type = TYPES.includes(b.type as RoundType) ? (b.type as RoundType) : 'classic';
    const old = db.rounds.find((r) => r.id === b.id);
    let id = old && !seen.has(old.id) ? old.id : newId();
    while (seen.has(id)) id = newId();
    seen.add(id);
    const list = type === 'music' ? String(b.list ?? '') : '';
    if (type === 'music' && !PLAYLISTS.some((p) => p.key === list)) throw new RuleError(`Round ${i + 1} needs a playlist.`, 400);
    const kinds = type === 'speed' ? ['house'] : PRIZE_ORDER;
    const given = Array.isArray(b.prizes) ? (b.prizes as Record<string, unknown>[]) : [];
    const prizes: Prize[] = [];
    for (const kind of kinds as PrizeKind[]) {
      const p = given.find((x) => x?.kind === kind);
      if (!p) continue;
      const share = Math.round(Number(p.share));
      if (!(share >= 1 && share <= 1000)) throw new RuleError(`Round ${i + 1}: each prize needs a share between 1 and 1000.`, 400);
      prizes.push({ kind, share, bonus: String(p.bonus ?? '').trim().slice(0, 60) });
    }
    if (!prizes.some((p) => p.kind === 'house')) throw new RuleError(`Round ${i + 1} must end with a full house.`, 400);
    const pace = Math.round(Number(b.pace));
    const r = blankRound(id, i + 1, String(b.name ?? '').trim().slice(0, 40) || `Round ${i + 1}`, type, list, prizes,
      pace >= 2 && pace <= 60 ? pace : type === 'classic' ? 8 : 5);
    if (old?.host && old.id === id) r.host = old.host;
    return r;
  });
}

function startRound(db: DB, r: Round, now: number, rng: Rng) {
  const pool = poolFor(db, r);
  const { rows, cols } = SHAPE[r.type];
  if (r.type === 'music' && pool.length < rows * cols + 5) {
    throw new RuleError(`"${r.name}" needs at least ${rows * cols + 5} songs in its playlist.`);
  }
  r.sequence = shuffle(pool, rng);
  r.drawn = 0;
  r.callAt = null;
  r.stage = 0;
  r.claim = null;
  r.wins = [];
  r.cards = {};
  for (const t of liveTickets(db)) r.cards[t.id] = dealCard(r.type, pool, rng);
  // Bongo moments land early enough that the round is still running when they come up.
  const [lo, hi, count] = r.type === 'classic' ? [6, 40, 2] : r.type === 'music' ? [4, 16, 2] : [4, 10, 1];
  const at = new Set<number>();
  while (db.config.moments && at.size < count) at.add(lo + Math.floor(rng() * (hi - lo + 1)));
  r.momentAt = [...at].sort((a, b) => a - b);
  r.status = 'active';
  db.marks[r.id] = {};
  db.meta.currentRoundId = r.id;
  db.meta.moment = null;
  db.meta.flash = null;
  db.meta.resumeAt = null;
  void now;
}

// ---- running the night ---------------------------------------------------------------------------
/** How long the latest call takes before the next may follow. */
export function callGapMs(db: DB, r: Round): number {
  return (r.type === 'music' ? db.config.clipSec + r.pace : r.pace) * 1000;
}
/** When the next automatic call is due (null: none is coming). */
export function nextCallAt(db: DB, r: Round): number | null {
  if (db.meta.phase !== 'playing' || !db.meta.auto || r.drawn >= r.sequence.length) return null;
  const afterCall = r.callAt ? r.callAt + callGapMs(db, r) : 0;
  return Math.max(afterCall, db.meta.resumeAt ?? 0, db.meta.moment?.until ?? 0);
}

let seq = 0;
const nextId = (now: number) => (seq = Math.max(seq + 1, now));

/** Calls the next song or number, or fires the Bongo moment that is due first. */
export function draw(db: DB, now: number, rng: Rng = Math.random): 'call' | 'moment' {
  const r = currentRound(db);
  if (db.meta.phase !== 'playing' || !r) throw new RuleError('No round is being played.');
  if (r.drawn >= r.sequence.length) throw new RuleError('Everything has been called. Somebody has a full house: check the players list.');
  const due = r.momentAt.indexOf(r.drawn + 1);
  if (due >= 0 && db.config.moments) {
    r.momentAt.splice(due, 1);
    const m = MOMENTS[Math.floor(rng() * MOMENTS.length)];
    db.meta.moment = { id: nextId(now), key: m.key, until: now + MOMENT_SECONDS * 1000 };
    return 'moment';
  }
  db.meta.moment = null;
  db.meta.resumeAt = null;
  r.drawn++;
  r.callAt = now;
  return 'call';
}

/** Shows a Bongo moment now (admin's button), or clears the one on screen. */
export function setMoment(db: DB, now: number, key: string | null, rng: Rng = Math.random) {
  if (key === null) { db.meta.moment = null; return; }
  const m = MOMENTS.find((x) => x.key === key) ?? MOMENTS[Math.floor(rng() * MOMENTS.length)];
  db.meta.moment = { id: nextId(now), key: m.key, until: now + MOMENT_SECONDS * 1000 };
}

/** The big button. In the lobby it closes ticket sales and deals the first round. */
export function advance(db: DB, now: number, rng: Rng = Math.random, expect?: Phase): void {
  const { meta } = db;
  if (expect && expect !== meta.phase) throw new RuleError('The night has already moved on. Check the screen.');
  const r = currentRound(db);
  switch (meta.phase) {
    case 'lobby': {
      if (!liveTickets(db).length) throw new RuleError('Sell at least one ticket first.');
      const first = sortedRounds(db)[0];
      if (!first) throw new RuleError('Add a round first.');
      for (const x of db.rounds) if (x.type === 'music') {
        const need = SHAPE.music.rows * SHAPE.music.cols + 5;
        if (songsIn(db, x.list).length < need) throw new RuleError(`"${x.name}" needs at least ${need} songs in its playlist.`);
      }
      startRound(db, first, now, rng);
      meta.startedAt = now;
      meta.phase = 'intro';
      return;
    }
    case 'intro':
      meta.phase = 'playing';
      meta.resumeAt = now + 3000;
      return;
    case 'playing':
      draw(db, now, rng);
      return;
    case 'bingo':
      resolve(db, now);
      return;
    case 'roundEnd': {
      const next = sortedRounds(db).find((x) => x.status === 'pending');
      if (!next) { meta.phase = 'finale'; meta.currentRoundId = null; return; }
      startRound(db, next, now, rng);
      meta.phase = 'intro';
      return;
    }
    case 'finale':
      throw new RuleError('The night is finished.');
  }
  void r;
}

/** Automatic calling. Returns what happened, or null when there was nothing to do. */
export function autoStep(db: DB, now: number, rng: Rng = Math.random): 'call' | 'moment' | null {
  const r = currentRound(db);
  if (db.meta.phase !== 'playing' || !r) return null;
  const due = nextCallAt(db, r);
  if (due === null || now < due) return null;
  return draw(db, now, rng);
}

export type ClaimResult = { ok: true; first: boolean } | { ok: false; reason: string };

/** A player presses BINGO. A wrong call is shown on the TV; a right one stops the round. */
export function claimBingo(db: DB, ticketId: string, now: number, rng: Rng = Math.random): ClaimResult {
  const r = currentRound(db);
  const t = db.tickets.find((x) => x.id === ticketId && !x.voided);
  if (!r || !t || (db.meta.phase !== 'playing' && db.meta.phase !== 'bingo')) return { ok: false, reason: 'No round is being played right now.' };
  const kind = r.claim?.kind ?? stageKind(r);
  const card = r.cards[t.id];
  if (!kind || !card) return { ok: false, reason: 'You have no card for this round.' };
  const valid = toGo(card, r.type, calledSet(r), kind) === 0;
  if (!valid) {
    if (db.meta.phase === 'playing') {
      db.meta.flash = { id: nextId(now), name: playerName(t), forfeit: FORFEITS[Math.floor(rng() * FORFEITS.length)], at: now };
    }
    return { ok: false, reason: 'Not yet! Something you dabbed has not been called.' };
  }
  if (r.claim) {
    if (!r.claim.ticketIds.includes(t.id)) r.claim.ticketIds.push(t.id);
    return { ok: true, first: false };
  }
  r.claim = { kind, ticketIds: [t.id], at: now };
  db.meta.phase = 'bingo';
  db.meta.moment = null;
  db.meta.flash = null;
  return { ok: true, first: true };
}

/** Admin calls it for a player who has won without noticing. */
export function award(db: DB, ticketId: string, now: number): void {
  const res = claimBingo(db, ticketId, now, () => 0);
  if (!res.ok) { db.meta.flash = null; throw new RuleError('That player has not won yet.'); }
}

/** Pays the prize and moves on. `winnerId` settles a tie (after the dance-off): that player takes it all. */
export function resolve(db: DB, now: number, winnerId?: string): void {
  const r = currentRound(db);
  if (db.meta.phase !== 'bingo' || !r?.claim) throw new RuleError('There is no bingo to settle.');
  const ids = winnerId ? r.claim.ticketIds.filter((x) => x === winnerId) : r.claim.ticketIds;
  if (!ids.length) throw new RuleError('That player did not call bingo.', 400);
  const amount = prizeAmounts(db).get(r.id)?.[r.stage] ?? 0;
  r.wins.push({ kind: r.claim.kind, ticketIds: ids, amountEach: Math.floor(amount / ids.length), at: now });
  r.claim = null;
  r.stage++;
  if (r.stage >= r.prizes.length) {
    r.status = 'done';
    db.meta.phase = 'roundEnd';
    db.meta.resumeAt = null;
  } else {
    db.meta.phase = 'playing';
    db.meta.resumeAt = now + 5000;
  }
}

// ---- views ---------------------------------------------------------------------------------------
function summary(db: DB, r: Round, amounts: number[]): RoundSummary {
  const prizes: PrizeView[] = r.prizes.map((p, i) => {
    const win = r.wins.find((w) => w.kind === p.kind);
    return {
      kind: p.kind, amount: amounts[i] ?? 0, bonus: p.bonus,
      winners: win ? win.ticketIds.map((id) => playerName(db.tickets.find((t) => t.id === id))) : [],
      amountEach: win ? win.amountEach : null,
    };
  });
  return { id: r.id, order: r.order, name: r.name, type: r.type, status: r.status, prizes };
}

/** The file the TV should play for the latest call: a song, or the host calling the number. */
export function callAudioPath(db: DB, r: Round | null): string | null {
  if (!r || !r.drawn) return null;
  const n = r.sequence[r.drawn - 1];
  if (r.type === 'music') return null; // songs are looked up by the app (it knows which files exist)
  return db.host.enabled ? db.host.calls[String(n)]?.audio?.path ?? null : null;
}

export function publicState(db: DB, now: number): PublicState {
  const { meta, config } = db;
  const amounts = prizeAmounts(db);
  const rounds = sortedRounds(db);
  const r = currentRound(db);
  const live = liveTickets(db);
  let round: PublicRound | null = null;
  if (r) {
    const songs = new Map(db.songs.map((s) => [s.id, s]));
    const music = r.type === 'music';
    const clipMs = config.clipSec * 1000;
    const view = (i: number): CallView => {
      const n = r.sequence[i];
      const latest = i === r.drawn - 1;
      const at = latest ? r.callAt ?? now : 0;
      // A song's name stays hidden while it plays, so the room has to recognise it.
      const revealed = !music || !latest || now >= at + clipMs || meta.phase !== 'playing';
      const s = music ? songs.get(n) : undefined;
      return {
        seq: i + 1, n, at,
        title: music ? (revealed ? s?.title ?? '?' : null) : null,
        artist: music ? (revealed ? s?.artist ?? '' : null) : null,
        nickname: music ? null : CALLS[n]?.name ?? null,
        shout: music ? null : CALLS[n]?.shout ?? null,
        audioUrl: null, start: s?.start ?? 0, clipSec: config.clipSec,
      };
    };
    const kind = stageKind(r);
    const called = calledSet(r);
    const close = { one: 0, two: 0 };
    if (kind && meta.phase === 'playing') {
      for (const t of live) {
        const card = r.cards[t.id];
        if (!card) continue;
        const need = toGo(card, r.type, called, kind);
        if (need === 1) close.one++; else if (need === 2) close.two++;
      }
    }
    const stageAmount = amounts.get(r.id)?.[r.stage] ?? 0;
    round = {
      ...summary(db, r, amounts.get(r.id) ?? []),
      ...SHAPE[r.type],
      listName: music ? PLAYLISTS.find((p) => p.key === r.list)?.name ?? null : null,
      stage: kind,
      drawn: r.drawn,
      total: r.sequence.length,
      call: r.drawn ? view(r.drawn - 1) : null,
      called: Array.from({ length: r.drawn }, (_, i) => { const c = view(i); return { seq: c.seq, n: c.n, title: c.title, artist: c.artist }; }),
      items: music ? songsIn(db, r.list).map((s) => ({ n: s.id, title: s.title, artist: s.artist })) : null,
      nextAt: nextCallAt(db, r),
      close,
      claim: r.claim ? {
        kind: r.claim.kind,
        winners: r.claim.ticketIds.map((id) => { const t = db.tickets.find((x) => x.id === id); return { ticketNo: t?.no ?? 0, name: playerName(t) }; }),
        amount: stageAmount,
        amountEach: Math.floor(stageAmount / r.claim.ticketIds.length),
        bonus: r.prizes[r.stage]?.bonus ?? '',
      } : null,
    };
  }
  const m = meta.moment && now < meta.moment.until ? MOMENTS.find((x) => x.key === meta.moment!.key) : undefined;
  return {
    serverTime: now,
    night: { title: config.title, ticketPrice: config.ticketPrice, charityPct: config.charityPct, speakCalls: config.speakCalls },
    phase: meta.phase,
    auto: meta.auto,
    players: {
      sold: live.length,
      joined: live.filter((t) => t.name).length,
      names: live.filter((t) => t.name).sort((a, b) => (a.joinedAt ?? 0) - (b.joinedAt ?? 0)).map((t) => t.name!),
    },
    pot: pot(db),
    rounds: rounds.map((x) => summary(db, x, amounts.get(x.id) ?? [])),
    round,
    moment: m ? { id: meta.moment!.id, title: m.title, text: m.text, emoji: m.emoji, until: meta.moment!.until } : null,
    flash: meta.flash && now - meta.flash.at < 9000 ? meta.flash : null,
    host: { enabled: db.host.enabled, cue: null },
  };
}

export function meView(db: DB, t: Ticket, lockedUntil: number): Me {
  const r = currentRound(db);
  const wins: Me['wins'] = [];
  for (const x of sortedRounds(db)) for (const w of x.wins) {
    if (w.ticketIds.includes(t.id)) wins.push({ round: x.name, kind: w.kind, amount: w.amountEach });
  }
  return {
    ticketNo: t.no, name: t.name, voided: t.voided,
    roundId: r?.id ?? null,
    card: r?.cards[t.id] ?? null,
    marks: r ? db.marks[r.id]?.[t.id] ?? [] : [],
    lockedUntil, wins,
  };
}

export function adminPlayers(db: DB): AdminPlayer[] {
  const r = currentRound(db);
  const kind = r ? r.claim?.kind ?? stageKind(r) : null;
  const called = r ? calledSet(r) : new Set<number>();
  return [...db.tickets].sort((a, b) => a.no - b.no).map((t) => ({
    id: t.id, no: t.no, code: t.code, name: t.name, joined: !!t.name, voided: t.voided, createdAt: t.createdAt,
    toGo: r && kind && r.cards[t.id] && !t.voided ? toGo(r.cards[t.id], r.type, called, kind) : null,
  }));
}

/** Tidies a name typed on a phone. */
export function cleanName(v: unknown): string {
  return String(v ?? '').replace(/[\u0000-\u001f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 20);
}
