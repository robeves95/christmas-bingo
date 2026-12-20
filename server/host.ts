// Virtual Host: script drafting and the ElevenLabs text-to-speech client.
import { SHAPE } from '../shared/cards.ts';
import { CALLS } from '../shared/fun.ts';
import { PLAYLISTS } from '../shared/songs.ts';
import type { Clip, ClipStatus, Config, HostSettings, PrizeKind, Round, WinKind } from '../shared/types.ts';
import { formatMoney } from '../shared/types.ts';
import { RuleError } from './engine.ts';

export const MODELS = [
  { id: 'eleven_v4', name: 'Eleven v4 (most expressive)' },
  { id: 'eleven_v4_turbo', name: 'Eleven v4 Turbo' },
  { id: 'eleven_v3', name: 'Eleven v3' },
  { id: 'eleven_multilingual_v2', name: 'Multilingual v2' },
];

/** v3/v4 understand [audio tags]; older models would read them aloud, so they are stripped. */
export const supportsTags = (modelId: string) => /v3|v4/.test(modelId);
export const stripTags = (text: string) => text.replace(/\[[^\]]*\]\s*/g, '').replace(/\s{2,}/g, ' ').trim();

export function clipStatus(clip: Clip | undefined, host: HostSettings): ClipStatus {
  if (!clip?.text.trim()) return 'empty';
  if (!clip.audio) return 'missing';
  const a = clip.audio;
  return a.text === clip.text && a.voiceId === host.voiceId && a.modelId === host.modelId ? 'ready' : 'stale';
}

/** Whether the clip's avatar video was lip-synced to the audio it has now. */
export function avatarStatus(clip: Clip | undefined): 'none' | 'ready' | 'stale' {
  if (!clip?.avatar) return 'none';
  return clip.audio && clip.avatar.audioAt === clip.audio.at ? 'ready' : 'stale';
}

// ---- drafting -------------------------------------------------------------------------------
const PRIZE_SAY: Record<PrizeKind, string> = { line: 'one line', twoLines: 'two lines', house: 'a full house' };
const list = (parts: string[]) => (parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);

export function draftWelcome(config: Config, rounds: Round[]): string {
  const title = config.title || 'Bongo Bingo';
  return [
    `[excited] Good evening, and welcome to ${title}!`,
    "[cheerful] Merry Christmas, everyone. I hope you've left room after the turkey, because tonight you will be dancing.",
    `[warm] I'm your caller. We've got ${rounds.length} ${rounds.length === 1 ? 'round' : 'rounds'}, and one ticket plays them all.`,
    'Scan the code on your ticket, tell your phone your name, and your card appears by magic.',
    "When something is called, dab it. When your phone lights up, hit the big bingo button, and shout it as well, so we can all be jealous.",
    "[mischievously] One warning. Call bingo when you haven't got it, and the whole room finds out. There will be a forfeit.",
    '[excited] Phones out. Eyes down. Antlers up!',
  ].join(' ');
}

export function draftRoundIntro(round: Round, total: number, clipSec: number): string {
  const { rows, cols } = SHAPE[round.type];
  const last = round.order === total && total > 1;
  const open = last
    ? `[building] It's the last round of the night! Round ${round.order}: ${round.name}!`
    : `[excited] Round ${round.order}: ${round.name}!`;
  const prizes = `We're playing for ${list(round.prizes.map((p) => PRIZE_SAY[p.kind]))}.`;
  const extras = round.prizes.filter((p) => p.bonus).map((p) => `${PRIZE_SAY[p.kind]} also wins ${p.bonus}`);
  const bonus = extras.length ? `[amused] And ${list(extras)}. Lucky you.` : '';
  switch (round.type) {
    case 'music': {
      const pl = PLAYLISTS.find((p) => p.key === round.list)?.name.toLowerCase() ?? 'songs';
      return [
        open,
        `[cheerful] This is music bingo. Your card is ${rows * cols} songs, all ${pl}.`,
        `I play ${clipSec} seconds of a song. If you know it and it's on your card, dab it. A line is ${cols} across.`,
        "[mischievously] Singing along is allowed. Singing the wrong song to put people off is encouraged.",
        prizes, bonus,
        '[excited] Here comes the first one!',
      ].filter(Boolean).join(' ');
    }
    case 'classic':
      return [
        open,
        '[warm] Proper bingo now. Numbers one to ninety, fifteen on your ticket, three rows of five.',
        "[cheerful] Some numbers come with something to shout back. It'll be on the screen, and I expect volume.",
        prizes, bonus,
        '[firmly] Eyes down for the first number.',
      ].filter(Boolean).join(' ');
    case 'speed':
      return [
        open,
        '[urgent] This one is fast. Nine numbers on your card, one to thirty, and only a full house counts.',
        "No lines, no mercy, no time to check your neighbour's card.",
        prizes, bonus,
        '[excited] Fingers ready. Go!',
      ].filter(Boolean).join(' ');
  }
}

export function draftFinale(config: Config): string {
  return [
    "[warm] And that's the end of the bingo!",
    `Thank you all for playing ${config.title || 'Bongo Bingo'}. Winners, come and collect your prizes at the front.`,
    "[amused] Everybody else, your prize is the memory of that dancing.",
    '[cheerful] Have a very merry Christmas, and a happy new year!',
    '[laughs] Goodnight, everybody!',
  ].join(' ');
}

export function draftFalseCall(): string {
  return "[laughs] Hold on. False alarm! [mischievously] Somebody's been a bit keen. Forfeit time. It's on the screen.";
}

/** "88" -> "Two fat ladies. 88." Kept short so calls stay quick. */
export function draftCall(n: number): string {
  const c = CALLS[n];
  return c ? `${c.name}. ${n < 10 ? 'Number ' : ''}${n}.` : `Number ${n}.`;
}

/** The winner lines stop just before the name: the player's own name clip is played straight after. */
export function draftWinner(kind: WinKind): string {
  switch (kind) {
    case 'line': return '[excited] Bingo! We have a line! [building] A big round of applause for...';
    case 'twoLines': return '[excited] Bingo! Two lines! [building] Make some noise for...';
    case 'house': return '[excited] Bingo! Full house! [building] Everybody on your feet for...';
    case 'tie': return "[excited] Bingo! And more than one of you! [mischievously] You know what that means. Dance off! Come to the front...";
  }
}
/** What is spoken for one player's name clip. */
export const nameText = (name: string) => `[excited] ${name}!`;

/** What the host says when someone wins, made on the spot (used when the ready-made clips are missing). */
export function winnerLine(names: string[], kind: PrizeKind, amountEach: number, bonus: string): string {
  const who = list(names);
  const what = kind === 'house' ? 'a full house' : kind === 'twoLines' ? 'two lines' : 'a line';
  if (names.length > 1) {
    return `[excited] Bingo! ${who} all have ${what}! [mischievously] You know what that means. Dance off!`;
  }
  const money = amountEach > 0 ? ` ${who} wins ${formatMoney(amountEach)}${bonus ? `, and ${bonus}` : ''}!` : bonus ? ` ${who} wins ${bonus}!` : '';
  return `[excited] Bingo! ${who} has ${what}!${money}`;
}

// ---- ElevenLabs ---------------------------------------------------------------------------
const BASE = () => process.env.ELEVENLABS_BASE ?? 'https://api.elevenlabs.io';

async function el(key: string, path: string, init: RequestInit = {}): Promise<Response> {
  const res = await fetch(BASE() + path, {
    ...init,
    headers: { 'xi-api-key': key, ...(init.headers ?? {}) },
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) {
    let detail = '';
    try {
      const j = await res.json() as { detail?: { message?: string } | string };
      detail = typeof j.detail === 'string' ? j.detail : (j.detail?.message ?? '');
    } catch { /* not json */ }
    if (res.status === 401) throw new RuleError(`ElevenLabs rejected the API key.${detail ? ` (${detail})` : ''}`, 400);
    throw new RuleError(`ElevenLabs error ${res.status}${detail ? `: ${detail}` : ''}`, 502);
  }
  return res;
}

interface ElVoice { voice_id: string; name: string; category?: string; preview_url?: string | null }

export async function listVoices(key: string, all: boolean) {
  const out: ElVoice[] = [];
  const categories = all ? [null] : ['cloned', 'professional'];
  for (const category of categories) {
    let token: string | null = null;
    for (let page = 0; page < 10; page++) {
      const q = new URLSearchParams({ page_size: '100' });
      if (category) q.set('category', category);
      if (token) q.set('next_page_token', token);
      const j = await (await el(key, `/v2/voices?${q}`)).json() as { voices: ElVoice[]; has_more?: boolean; next_page_token?: string | null };
      out.push(...(j.voices ?? []));
      if (!j.has_more || !j.next_page_token) break;
      token = j.next_page_token;
    }
  }
  return out
    .map((v) => ({ voiceId: v.voice_id, name: v.name, category: v.category ?? '', previewUrl: v.preview_url ?? null }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function checkKey(key: string) {
  await el(key, '/v2/voices?page_size=1');
}

export async function speak(key: string, voiceId: string, modelId: string, text: string): Promise<Buffer> {
  const res = await el(key, `/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
    body: JSON.stringify({
      text: supportsTags(modelId) ? text : stripTags(text),
      model_id: modelId,
    }),
  });
  return Buffer.from(await res.arrayBuffer());
}
