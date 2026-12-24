import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { JukeState } from '../shared/types.ts';
import { createApp } from './app.ts';
import { splitTitle, videoIdOf } from './jukebox.ts';
import { DEFAULT_TRACKS } from './jukebox-songs.ts';
import { FileStore, LocalMediaStore } from './store/file.ts';

let dir = '';
let base = '';
let token = '';
let app: Awaited<ReturnType<typeof createApp>>;
let server: ReturnType<Awaited<ReturnType<typeof createApp>>['app']['listen']>;
const realFetch = globalThis.fetch;
// A stand-in for YouTube's "what is this video" lookup.
const yt = createServer((req, res) => {
  const id = /v%3D([\w-]{11})/.exec(req.url ?? '')?.[1] ?? '';
  if (id.startsWith('BLOCKED')) { res.statusCode = 401; res.end('Unauthorized'); return; }
  if (id.startsWith('MISSING')) { res.statusCode = 404; res.end('Not Found'); return; }
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ title: `The Testers - Song ${id} (Official Video)`, author_name: 'TheTestersVEVO' }));
});

async function call<T = JukeState>(method: string, url: string, body?: unknown, auth = true) {
  const res = await realFetch(base + url, {
    method, headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) as T };
}
const juke = async () => (await call('GET', '/api/jukebox/state', undefined, false)).body;
const now = (s: JukeState) => s.lists[s.mode].find((t) => t.id === s.nowId);

before(async () => {
  yt.listen(0);
  const ytPort = (yt.address() as AddressInfo).port;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const u = String(input instanceof Request ? input.url : input);
    return realFetch(u.startsWith('https://www.youtube.com/') ? u.replace('https://www.youtube.com', `http://127.0.0.1:${ytPort}`) : input, init);
  }) as typeof fetch;
  dir = await mkdtemp(path.join(tmpdir(), 'bingo-juke-'));
  app = await createApp({ store: new FileStore(dir), media: new LocalMediaStore(dir), password: 'pw', secret: 's' });
  server = app.app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  token = (await call<{ token: string }>('POST', '/api/auth/login', { password: 'pw' })).body.token;
});
after(async () => { globalThis.fetch = realFetch; await app.close(); server.close(); yt.close(); await rm(dir, { recursive: true, force: true }); });

describe('the jukebox', () => {
  it('reads YouTube links and tidies titles', () => {
    assert.equal(videoIdOf('https://www.youtube.com/watch?v=yXQViqx6GMY&list=PL123'), 'yXQViqx6GMY');
    assert.equal(videoIdOf('https://youtu.be/E8gmARGvPlI?si=abc'), 'E8gmARGvPlI');
    assert.equal(videoIdOf('music.youtube.com/watch?v=E8gmARGvPlI'), 'E8gmARGvPlI');
    assert.equal(videoIdOf('https://www.youtube.com/shorts/E8gmARGvPlI'), 'E8gmARGvPlI');
    assert.equal(videoIdOf('https://example.com/watch?v=E8gmARGvPlI'), null);
    assert.equal(videoIdOf('https://www.youtube.com/playlist?list=PL123'), null);
    assert.deepEqual(splitTitle('Wham! - Last Christmas (Official Video)', 'WHAM!'), { artist: 'Wham!', title: 'Last Christmas' });
    assert.deepEqual(splitTitle('Driving Home for Christmas', 'Chris Rea - Topic'), { artist: 'Chris Rea', title: 'Driving Home for Christmas' });
  });

  it('comes with two starter lists and no repeats in them', async () => {
    const s = await juke();
    assert.equal(s.mode, 'dinner');
    assert.equal(s.playing, false);
    for (const m of ['dinner', 'party'] as const) {
      assert.ok(s.lists[m].length >= 40, `${m} has ${s.lists[m].length}`);
      assert.equal(new Set(DEFAULT_TRACKS[m].map((t) => t[0])).size, DEFAULT_TRACKS[m].length);
      assert.ok(DEFAULT_TRACKS[m].every((t) => /^[\w-]{11}$/.test(t[0]) && t[1] && t[2]));
    }
    assert.ok(s.volume.dinner < s.volume.party, 'dinner is quieter');
  });

  it('needs the password to control it', async () => {
    assert.equal((await call('POST', '/api/jukebox/play', {}, false)).status, 401);
  });

  it('plays, lines up the next song and moves on when the TV says one has finished', async () => {
    let s = (await call('POST', '/api/jukebox/play', {})).body;
    assert.equal(s.playing, true);
    assert.ok(now(s) && s.nextId && s.nextId !== s.nowId);
    const [first, second, seq] = [s.nowId, s.nextId, s.seq];
    await call('POST', '/api/jukebox/ended', { seq }, false);
    await call('POST', '/api/jukebox/ended', { seq }, false); // the TV says it twice: only one step
    s = await juke();
    assert.equal(s.nowId, second);
    assert.equal(s.seq, seq + 1);
    assert.notEqual(s.nextId, first, 'shuffle does not go straight back');
  });

  it('does not repeat a song until most of the list has played', async () => {
    const seen: string[] = [];
    for (let i = 0; i < 20; i++) { const s = (await call('POST', '/api/jukebox/skip', {})).body; seen.push(s.nowId!); }
    assert.equal(new Set(seen).size, seen.length);
  });

  it('plays a requested song next, or straight away', async () => {
    let s = await juke();
    const want = s.lists.dinner.find((t) => t.id !== s.nowId && t.id !== s.nextId)!;
    s = (await call('POST', '/api/jukebox/queue', { id: want.id })).body;
    assert.equal(s.nextId, want.id);
    s = (await call('POST', '/api/jukebox/skip', {})).body;
    assert.equal(s.nowId, want.id);
    assert.deepEqual(s.queue, []);
    const other = s.lists.dinner.find((t) => t.id !== s.nowId)!;
    assert.equal((await call('POST', '/api/jukebox/now', { id: other.id })).body.nowId, other.id);
  });

  it('skips a video that will not play and stops offering it', async () => {
    let s = await juke();
    const broken = s.nowId!;
    await call('POST', '/api/jukebox/failed', { seq: s.seq }, false);
    s = await juke();
    assert.notEqual(s.nowId, broken);
    assert.equal(s.lists.dinner.find((t) => t.id === broken)!.bad, true);
    assert.equal(s.playing, true);
    assert.equal((await call('POST', '/api/jukebox/now', { id: broken })).status, 404);
  });

  it('switches to the party list with its own volume', async () => {
    await call('POST', '/api/jukebox/volume', { volume: 20 });
    const s = (await call('POST', '/api/jukebox/mode', { mode: 'party' })).body;
    assert.equal(s.mode, 'party');
    assert.ok(now(s)!.id.startsWith('p-'));
    assert.equal(s.volume.dinner, 20);
    assert.equal(s.volume.party, 90);
  });

  it('adds songs from links, names them from YouTube and explains the ones it cannot use', async () => {
    const before = (await juke()).lists.party.length;
    const r = (await call<{ added: number; already: number; problems: string[]; state: JukeState }>('POST', '/api/jukebox/add', {
      mode: 'party',
      links: 'https://youtu.be/AAAAAAAAAA1\nhttps://www.youtube.com/watch?v=BLOCKED0001 not-a-link https://youtu.be/MISSING0001',
      videoIds: ['AAAAAAAAAA2', 'AAAAAAAAAA1', DEFAULT_TRACKS.party[0][0]],
    })).body;
    assert.equal(r.added, 2);
    assert.equal(r.already, 1);
    assert.equal(r.problems.length, 3);
    const added = r.state.lists.party.slice(before);
    assert.deepEqual(added.map((t) => [t.videoId, t.artist, t.title]), [['AAAAAAAAAA1', 'The Testers', 'Song AAAAAAAAAA1'], ['AAAAAAAAAA2', 'The Testers', 'Song AAAAAAAAAA2']]);
  });

  it('removes a song, moving on if it was playing', async () => {
    let s = await juke();
    const playing = s.nowId!;
    s = (await call('POST', '/api/jukebox/remove', { mode: 'party', id: playing })).body;
    assert.ok(!s.lists.party.some((t) => t.id === playing));
    assert.ok(s.nowId && s.nowId !== playing);
  });
});
