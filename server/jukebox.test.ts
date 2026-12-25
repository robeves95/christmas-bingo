import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { JukeFound, JukeState } from '../shared/types.ts';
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
const searches: string[] = [];
let down = false;
let pages = 0;
// A stand-in for YouTube's "what is this video" lookup.
const yt = createServer((req, res) => {
  if (req.url?.startsWith('/results')) {
    if (!down) { res.statusCode = 404; res.end('no'); return; }
    pages += 1;
    res.end(`<html><script>var ytInitialData = ${JSON.stringify({ a: [{ videoWithContextRenderer: { videoId: 'PAGEsong004', headline: { runs: [{ text: 'The Pagers - From The Page' }] }, shortBylineText: { runs: [{ text: 'Pagers' }] }, lengthText: { runs: [{ text: '2:30' }] } } }] })};</script></html>`);
    return;
  }
  if (req.url?.startsWith('/youtubei/v1/search')) {
    if (down) { res.statusCode = 429; res.end('Too many'); return; }
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      searches.push(String(JSON.parse(body).query));
      const video = (videoId: string, title: string, length: string) => ({ videoRenderer: { videoId, title: { runs: [{ text: title }] }, ownerText: { runs: [{ text: 'Some Channel' }] }, lengthText: { simpleText: length } } });
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ contents: { deep: [{ items: [video('FOUNDsong01', 'The Finders - Any Song (Official Video)', '3:21'), video('FOUNDlong02', 'Ten hours of rain', '10:00:00'), { channelRenderer: {} }, video('BLOCKEDvid3', 'The Blockers - No Entry', '4:00')] }] } }));
    });
    return;
  }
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

  it('skips a song that only had a hiccup, but keeps it in the list', async () => {
    let s = await juke();
    const { nowId, seq } = s;
    await call('POST', '/api/jukebox/failed', { seq, code: 5 }, false);
    await call('POST', '/api/jukebox/failed', { seq, code: 5 }, false); // asked twice: moves on once
    s = await juke();
    assert.equal(s.seq, seq + 1);
    assert.notEqual(s.nowId, nowId);
    assert.ok(!s.lists.dinner.find((t) => t.id === nowId)!.bad);
    const blocked = s.nowId;
    await call('POST', '/api/jukebox/failed', { seq: s.seq, code: 150 }, false);
    s = await juke();
    assert.equal(s.lists.dinner.find((t) => t.id === blocked)!.bad, true);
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

  it('lets phones pick songs, a few each, and shows whose pick it is', async () => {
    const ask = (id: string, phone: string, name = 'Nan') => call<{ place?: number; error?: string }>('POST', '/api/jukebox/request', { id, name, phone }, false);
    let s = await juke();
    const free = s.lists.party.filter((t) => t.id !== s.nowId && !t.bad);
    assert.equal((await ask(free[0].id, 'phone-a')).body.place, 1);
    assert.equal((await ask(free[0].id, 'phone-b')).status, 409, 'already picked');
    assert.equal((await ask(s.nowId!, 'phone-b')).status, 409, 'playing now');
    assert.equal((await ask(free[1].id, 'phone-a')).body.place, 2);
    assert.equal((await ask(free[2].id, 'phone-a')).body.place, 3);
    assert.equal((await ask(free[3].id, 'phone-a')).status, 409, 'three waiting is the most for one phone');
    assert.equal((await ask(free[3].id, 'phone-b', '  <b>Grandad</b>  ')).body.place, 4);
    s = await juke();
    assert.equal(s.nextId, free[0].id);
    assert.equal(s.by[free[0].id], 'Nan');
    assert.equal(s.by[free[3].id], 'b Grandad /b');
    assert.ok(!JSON.stringify(s).includes('phone-a'), 'phone ids stay private');
    await call('POST', '/api/jukebox/ended', { seq: s.seq }, false);
    s = await juke();
    assert.equal(s.nowId, free[0].id);
    assert.equal(s.nowBy, 'Nan');
    assert.equal(s.nextId, free[1].id);
    assert.equal((await ask(free[4].id, 'phone-a')).body.place, 4, 'one played, so one more is allowed');
    await call('POST', '/api/jukebox/guests', { on: false });
    assert.equal((await ask(free[5].id, 'phone-c')).status, 403);
    await call('POST', '/api/jukebox/guests', { on: true });
  });

  it('keeps the host\'s pictures', async () => {
    const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(300)]);
    const up = await realFetch(`${base}/api/jukebox/photo`, { method: 'POST', headers: { 'Content-Type': 'image/png', Authorization: `Bearer ${token}` }, body: png });
    assert.equal(up.status, 200);
    const s = await juke();
    assert.equal(s.photos.length, 1);
    const got = await realFetch(`${base}/api/jukebox/photo/${s.photos[0].id}`);
    assert.equal(got.status, 200);
    assert.equal((await got.arrayBuffer()).byteLength, png.length);
    assert.equal((await realFetch(`${base}/api/jukebox/photo`, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: png })).status, 401);
    await call('POST', '/api/jukebox/photo/remove', { id: s.photos[0].id });
    assert.equal((await juke()).photos.length, 0);
  });

  it('starts up when a phone picks the first song, but not if the host paused one', async () => {
    await call('POST', '/api/jukebox/pause', {});
    let s = (await call('POST', '/api/jukebox/mode', { mode: 'dinner' })).body;
    assert.equal(s.nowId, null);
    assert.equal(s.playing, false);
    const first = s.lists.dinner.find((t) => !t.bad)!;
    await call('POST', '/api/jukebox/request', { id: first.id, name: 'Jo', phone: 'phone-z' }, false);
    s = await juke();
    assert.equal(s.playing, true);
    assert.equal(s.nowId, first.id);
    assert.equal(s.nowBy, 'Jo');
    await call('POST', '/api/jukebox/pause', {});
    const other = s.lists.dinner.find((t) => !t.bad && t.id !== first.id)!;
    await call('POST', '/api/jukebox/request', { id: other.id, name: 'Jo', phone: 'phone-z' }, false);
    s = await juke();
    assert.equal(s.playing, false, 'a paused jukebox stays paused');
    assert.equal(s.nextId, other.id);
    await call('POST', '/api/jukebox/play', {});
    await call('POST', '/api/jukebox/mode', { mode: 'party' });
  });

  it('lets a phone find and pick any song on YouTube, with a name', async () => {
    const ask = (body: object) => call<{ place?: number; error?: string }>('POST', '/api/jukebox/request', body, false);
    const find = (q: string) => call<{ songs: JukeFound[]; error?: string }>('GET', `/api/jukebox/search?q=${encodeURIComponent(q)}`, undefined, false);
    let r = await find('any song');
    assert.deepEqual(r.body.songs.map((s) => s.videoId), ['FOUNDsong01', 'BLOCKEDvid3'], 'the ten-hour video and the channel are left out');
    assert.deepEqual(r.body.songs[0], { videoId: 'FOUNDsong01', length: '3:21', artist: 'The Finders', title: 'Any Song' });
    await find('Any  Song');
    const sent = searches.length;
    await find('any song');
    assert.equal(searches.length, sent, 'the same search is not sent to YouTube again');
    assert.equal((await find('a')).body.songs.length, 0);

    const before = await juke();
    assert.equal((await ask({ videoId: 'FOUNDsong01', phone: 'phone-y', name: '   ' })).status, 400, 'a name is needed');
    assert.equal((await ask({ id: before.lists.party.find((t) => t.id !== before.nowId && !before.queue.includes(t.id))!.id, phone: 'phone-y' })).status, 400);
    assert.equal((await ask({ videoId: 'BLOCKEDvid3', phone: 'phone-y', name: 'Jo' })).status, 409);
    assert.equal((await ask({ videoId: 'nope', phone: 'phone-y', name: 'Jo' })).status, 400);
    const ok = await ask({ videoId: 'FOUNDsong01', phone: 'phone-y', name: 'Jo' });
    assert.equal(ok.status, 200);
    let s = await juke();
    const guest = s.lists.party.find((t) => t.videoId === 'FOUNDsong01')!;
    assert.equal(guest.guest, true);
    assert.equal(guest.title, 'Song FOUNDsong01', 'named by YouTube, not by the phone');
    assert.equal(s.by[guest.id], 'Jo');
    assert.equal(s.queue.at(-1), guest.id);
    assert.equal((await ask({ videoId: 'FOUNDsong01', phone: 'phone-x', name: 'Al' })).status, 409, 'already waiting');
    assert.equal(s.lists.party.length, before.lists.party.length + 1);
    // Play through to it, then past it: it leaves the list and shuffle never brings it back.
    for (let i = 0; i < 40 && s.nowId !== guest.id; i++) { await call('POST', '/api/jukebox/ended', { seq: s.seq }, false); s = await juke(); }
    assert.equal(s.nowId, guest.id);
    assert.equal(s.nowBy, 'Jo');
    await call('POST', '/api/jukebox/ended', { seq: s.seq }, false);
    s = await juke();
    assert.ok(!s.lists.party.some((t) => t.guest), 'gone once played');
    assert.equal(s.lists.party.length, before.lists.party.length);

    // When YouTube refuses the quick way in, the search falls back to reading its results page.
    down = true;
    r = await find('another one');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.songs, [{ videoId: 'PAGEsong004', length: '2:30', artist: 'The Pagers', title: 'From The Page' }]);
    assert.ok(pages >= 1);
    down = false;

    await call('POST', '/api/jukebox/anysong', { on: false });
    assert.equal((await find('any song')).status, 403);
    assert.equal((await ask({ videoId: 'FOUNDsong01', phone: 'phone-y', name: 'Jo' })).status, 403);
    await call('POST', '/api/jukebox/anysong', { on: true });
  });

  it('removes a song, moving on if it was playing', async () => {
    let s = await juke();
    const playing = s.nowId!;
    s = (await call('POST', '/api/jukebox/remove', { mode: 'party', id: playing })).body;
    assert.ok(!s.lists.party.some((t) => t.id === playing));
    assert.ok(s.nowId && s.nowId !== playing);
  });
});
