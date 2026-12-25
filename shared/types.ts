// Types shared by the API server and the web apps (TV, admin, players' phones).

export type Phase = 'lobby' | 'intro' | 'playing' | 'bingo' | 'roundEnd' | 'finale';
export const PHASES: Phase[] = ['lobby', 'intro', 'playing', 'bingo', 'roundEnd', 'finale'];

/** music: a 3x5 card of songs. classic: a 90-ball ticket. speed: a 3x3 card of 1-30, full house only. */
export type RoundType = 'music' | 'classic' | 'speed';
export type PrizeKind = 'line' | 'twoLines' | 'house';
export const PRIZE_ORDER: PrizeKind[] = ['line', 'twoLines', 'house'];
export const PRIZE_LABEL: Record<PrizeKind, string> = { line: 'One line', twoLines: 'Two lines', house: 'Full house' };
export type RoundStatus = 'pending' | 'active' | 'done';

export interface Config {
  title: string;
  ticketPrice: number; // pence, one ticket covers every round
  charityPct: number; // 0-100, taken from the ticket money before prizes
  roundTo: number; // pence, prizes are rounded down to this
  clipSec: number; // how long each song plays in a music round
  /** Address printed in the ticket QR codes. Empty: the server's PUBLIC_URL, or wherever admin is open. */
  publicUrl: string;
  /** The TV's own voice reads a number when the Virtual Host has no clip for it. */
  speakCalls: boolean;
}

export interface Song {
  id: number;
  list: string; // key of the playlist it belongs to
  title: string;
  artist: string;
  fileName: string; // expected at songs/<fileName> in the media bucket
  start: number; // seconds into a full-length track where the clip starts
}
export interface Playlist { key: string; name: string }

export interface Prize {
  kind: PrizeKind;
  share: number; // weight: its part of the pot is share / (sum of every prize's share)
  bonus: string; // a silly extra prize, e.g. "a box of Coco Pops"
}

export interface Win {
  kind: PrizeKind;
  ticketIds: string[];
  amountEach: number;
  at: number;
}

/** A valid BINGO call being celebrated on the TV; more players can join it until admin moves on. */
export interface Claim {
  kind: PrizeKind;
  ticketIds: string[];
  at: number;
}

export interface Round {
  id: string;
  order: number;
  name: string;
  type: RoundType;
  list: string; // music rounds: the playlist key
  prizes: Prize[];
  pace: number; // seconds between calls when auto-calling (music: gap after each clip)
  status: RoundStatus;
  // ---- play state (set when the round starts) ----
  sequence: number[]; // every item in the order it will be called
  drawn: number; // how many have been called
  callAt: number | null; // when the latest call was made
  stage: number; // index into prizes of the prize being played for
  cards: Record<string, number[]>; // ticket id -> cells, row by row (0 = blank)
  claim: Claim | null;
  wins: Win[];
  host?: { intro: Clip };
}

export interface Ticket {
  id: string;
  no: number;
  code: string; // in the QR code: lets one phone play this ticket
  name: string | null;
  joinedAt: number | null;
  createdAt: number;
  voided: boolean;
  clientId: string | null;
  /** The host saying this player's name, made once ticket sales close. Stale when the name or voice changes. */
  nameAudio?: { path: string; name: string; voiceId: string; modelId: string } | null;
}

export interface Flash { id: number; name: string; forfeit: string; at: number }

export interface Meta {
  phase: Phase;
  currentRoundId: string | null;
  startedAt: number | null;
  nextTicketNo: number;
  auto: boolean; // calls are made automatically
  resumeAt: number | null; // automatic calling waits until then (after a win, at the start of a round)
  flash: Flash | null;
}

// ---- Virtual Host ----------------------------------------------------------------------------
export interface ClipAudio {
  path: string; // object path in the media bucket
  text: string; // the text it was generated from
  voiceId: string;
  modelId: string;
  at: number;
}
/** A lip-synced video of the host saying this clip's audio (made outside the app, e.g. HeyGen). */
export interface ClipAvatar {
  path: string;
  audioAt: number; // the `at` of the audio it was made from: a regenerated voice makes it stale
  at: number;
}
export interface Clip {
  text: string;
  audio: ClipAudio | null;
  avatar?: ClipAvatar | null;
  /** True while the text is our own draft: it is re-drafted when rounds change. Editing clears it. */
  auto?: boolean;
}

export interface HostSettings {
  enabled: boolean;
  voiceId: string | null;
  voiceName: string | null;
  modelId: string;
  /** Speak winners' names as they win (needs the API key on the night: name clips are made as the first round starts). */
  live: boolean;
  welcome: Clip;
  finale: Clip;
  falseCall: Clip;
  /** Number calls, by number ("1".."90"). */
  calls: Record<string, Clip>;
  /** "We have a winner..." lines that stop just before the name; the player's name clip follows. */
  winners?: Partial<Record<WinKind, Clip>>;
  /** Object path of the host's picture (the source image for avatar videos). */
  avatarImage?: string | null;
}

/** Which winner line to say: by prize, or "tie" when several players call together. */
export type WinKind = PrizeKind | 'tie';
export const WIN_KINDS: WinKind[] = ['line', 'twoLines', 'house', 'tie'];

export type ClipStatus = 'empty' | 'missing' | 'stale' | 'ready';
export interface HostItem {
  target: string; // "welcome" | "finale" | "false" | "<roundId>:intro" | "win:<kind>" | "call:<n>"
  group: string;
  label: string;
  text: string;
  status: ClipStatus;
  url: string | null;
  avatar: 'none' | 'ready' | 'stale';
  videoUrl: string | null;
}
export interface HostView {
  hasKey: boolean;
  enabled: boolean;
  live: boolean;
  voiceId: string | null;
  voiceName: string | null;
  modelId: string;
  models: { id: string; name: string }[];
  avatarImageUrl: string | null;
  /** Players' name clips: how many of the named players have one, and whether more are being made. */
  names: { ready: number; total: number; busy: boolean; error: string | null };
  items: HostItem[];
}
export interface HostVoice {
  voiceId: string;
  name: string;
  category: string;
  previewUrl: string | null;
}

// ---- what the TV and the phones see --------------------------------------------------------------
export interface CallView {
  seq: number; // 1-based position in the round
  n: number; // ball number, or song id
  at: number;
  /** Music: the title is revealed once the clip has finished. */
  title: string | null;
  artist: string | null;
  nickname: string | null; // number rounds: "Two fat ladies"
  shout: string | null; // number rounds: what the room shouts back
  audioUrl: string | null; // music: the song. Number rounds: the host's call, when made.
  start: number;
  clipSec: number;
}

export interface PrizeView {
  kind: PrizeKind;
  amount: number;
  bonus: string;
  winners: string[]; // names, once won
  amountEach: number | null;
}

export interface RoundSummary {
  id: string;
  order: number;
  name: string;
  type: RoundType;
  status: RoundStatus;
  prizes: PrizeView[];
}

export interface ClaimView {
  kind: PrizeKind;
  winners: { ticketNo: number; name: string }[];
  amount: number;
  amountEach: number;
  bonus: string;
}

export interface PublicRound extends RoundSummary {
  rows: number;
  cols: number;
  listName: string | null;
  stage: PrizeKind | null; // what is being played for now
  drawn: number;
  total: number;
  call: CallView | null;
  called: { seq: number; n: number; title: string | null; artist: string | null }[];
  /** Music: every song that might be on a card (the phones need the names). */
  items: { n: number; title: string; artist: string }[] | null;
  nextAt: number | null; // when the next automatic call is due
  /** Players who need exactly one / two more for the current prize. */
  close: { one: number; two: number };
  claim: ClaimView | null;
}

export interface PublicState {
  serverTime: number;
  night: { title: string; ticketPrice: number; charityPct: number; speakCalls: boolean };
  phase: Phase;
  auto: boolean;
  players: { sold: number; joined: number; names: string[] };
  pot: { gross: number; charity: number; prizes: number };
  rounds: RoundSummary[];
  round: PublicRound | null;
  flash: Flash | null;
  /** Virtual Host: the TV plays `cue.urls` in order whenever `cue.id` changes (empty = stop).
   *  `videos[i]`, when set, is a lip-synced avatar video of `urls[i]`, played (with its sound) instead. */
  host: { enabled: boolean; cue: { id: number; at: number; urls: string[]; videos?: (string | null)[] } | null };
}

/** One player's own view, sent to their phone alongside the public state. */
export interface Me {
  ticketNo: number;
  name: string | null;
  voided: boolean;
  roundId: string | null;
  card: number[] | null;
  marks: number[];
  /** Until this time (server clock) the BINGO button is locked, after a false call. */
  lockedUntil: number;
  wins: { round: string; kind: PrizeKind; amount: number }[];
}
export interface PlayerView { state: PublicState; me: Me }

// ---- admin ---------------------------------------------------------------------------------------
export interface AdminPlayer {
  id: string;
  no: number;
  code: string;
  name: string | null;
  joined: boolean;
  voided: boolean;
  createdAt: number;
  /** Cells still needed for the current prize (null when no round is running). */
  toGo: number | null;
}
export interface AdminSong extends Song { ready: boolean; url: string | null }

export interface Overview {
  config: Config;
  phase: Phase;
  joinBase: string; // tickets link to <joinBase>/t/<code>
  rounds: Round[];
  playlists: Playlist[];
  songs: AdminSong[];
  players: AdminPlayer[];
  canUndo: boolean;
  /** The song or number being called now, with its name (the TV hides song titles while they play). */
  nowCalling: string | null;
  state: PublicState;
}

export function formatMoney(pence: number): string {
  const neg = pence < 0;
  const abs = Math.abs(pence);
  const s = abs % 100 === 0 ? `£${(abs / 100).toLocaleString('en-GB')}` : `£${(abs / 100).toFixed(2)}`;
  return neg ? `-${s}` : s;
}

// ---- The night: one TV and one admin for every game ---------------------------------------------
/** One of the games the main screen can switch to. */
export interface NightApp {
  key: string;
  name: string;
  emoji: string;
  /** Address of its TV page and its admin page. */
  display: string;
  admin: string;
}
/** A line on the night's schedule. `app` is the game it switches the TV to, or null (food, a break). */
export interface NightItem {
  id: string;
  time: string;
  title: string;
  note: string;
  app: string | null;
}
export interface Night {
  /** Which built-in games this night has been offered (so a new one is added once, and stays removed if removed). */
  v?: number;
  title: string;
  subtitle: string;
  apps: NightApp[];
  schedule: NightItem[];
  /** What the TV shows: "home" (the schedule) or an app key. */
  showing: string;
  /** The schedule item most recently put on the TV: everything up to it counts as done. */
  currentItem: string | null;
  /** Goes up on every switch, so screens know to play the changeover. */
  seq: number;
  changedAt: number;
}
export interface NightState extends Night { serverTime: number }
/** The host's look round before the show: is every game up, and does Bingo have all its sound? */
export interface NightCheck {
  at: number;
  apps: { key: string; name: string; emoji: string; ok: boolean; ms: number; error: string | null }[];
  /** Songs in the playlists tonight's music rounds use. `error`: the files could not be looked up. */
  songs: { needed: number; missing: string[]; error: boolean };
  /** Numbers tonight's rounds can call. With the host off, the TV's own voice reads them all. */
  calls: { hostOn: boolean; needed: number; missing: number[]; error: boolean };
}

// ---- Christmas Day jukebox ----------------------------------------------------------------------
export type JukeMode = 'dinner' | 'party';
export const JUKE_MODES: JukeMode[] = ['dinner', 'party'];
export const JUKE_LABEL: Record<JukeMode, string> = { dinner: 'Christmas Dinner', party: 'Christmas Night' };
export interface JukeTrack {
  id: string;
  videoId: string;
  title: string;
  artist: string;
  /** Set when the TV could not play it (removed, or its owner blocks playing on other sites). It is skipped. */
  bad?: boolean;
  /** A guest found it on YouTube: it plays when its turn comes and then leaves the list. */
  guest?: boolean;
}
/** A song found by searching YouTube from a phone. */
export interface JukeFound { videoId: string; title: string; artist: string; length: string }
export interface Jukebox {
  mode: JukeMode;
  lists: Record<JukeMode, JukeTrack[]>;
  /** 0-100, remembered for each mode: dinner is quiet, the party is not. */
  volume: Record<JukeMode, number>;
  shuffle: boolean;
  playing: boolean;
  nowId: string | null;
  nextId: string | null;
  /** Songs asked for by the host, played before anything else. */
  queue: string[];
  /** Most recent first, so shuffle does not repeat itself. */
  recent: string[];
  /** Goes up every time a song starts, so the TV knows to start it (again). */
  seq: number;
  /** Whether people can pick songs from their phones (the QR code on the TV). */
  guests: boolean;
  /** Who asked for each waiting song: track id -> name ("" if they gave none). */
  by: Record<string, string>;
  /** Who asked for the song playing now, if anyone. */
  nowBy: string | null;
  /** Guests may pick any song on YouTube, not only the ones in the list. */
  anySong: boolean;
  /** The host's own pictures, shown on the jukebox's screen between songs and behind the cabinet. */
  photos: { id: string; path: string }[];
}
export interface JukeState extends Jukebox { serverTime: number }
/** How many songs one phone can have waiting, and how long the line can get. */
export const JUKE_PER_PHONE = 3;
export const JUKE_QUEUE_MAX = 30;
