import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { get } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { NightCheck, NightState } from '../shared/types.ts';
import { createApp } from './app.ts';
import { FileStore, LocalMediaStore } from './store/file.ts';

let dir = '';
let base = '';
let token = '';
let clock = 5_000_000;
/** Every address the night has visited, in place of the real games. */
const visits: string[] = [];
const visit = (async (url: string | URL | Request) => {
  visits.push(String(url));
  if (String(url).includes('traitors')) throw new TypeError('fetch failed');
  return new Response('hello', { status: String(url).includes('karaoke') ? 503 : 200 });
}) as typeof fetch;
let app: Awaited<ReturnType<typeof createApp>>;
let server: ReturnType<Awaited<ReturnType<typeof createApp>>['app']['listen']>;

async function call(method: string, url: string, body?: unknown, auth = true) {
  const res = await fetch(base + url, {
    method, headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) as NightState & { error?: string } };
}
const night = async () => (await call('GET', '/api/night/state', undefined, false)).body;
const start = async () => {
  app = await createApp({ store: new FileStore(dir), media: new LocalMediaStore(dir), password: 'pw', secret: 's', now: () => clock, webDir: path.join(dir, 'web'), fetch: visit });
  server = app.app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'bingo-night-'));
  // A stand-in for the built web app: one line per page, so the test can tell which one it was given.
  for (const [p, text] of [['', 'bingo home'], ['admin', 'bingo admin'], ['night', 'night tv'], ['night/admin', 'night host'], ['jukebox', 'jukebox tv'], ['jukebox/admin', 'jukebox controls']]) {
    await mkdir(path.join(dir, 'web', p), { recursive: true });
    await writeFile(path.join(dir, 'web', p, 'index.html'), text);
  }
  await start();
  token = ((await call('POST', '/api/auth/login', { password: 'pw' })).body as unknown as { token: string }).token;
});
after(async () => { await app.close(); server.close(); await rm(dir, { recursive: true, force: true }); });

describe('the night', () => {
  it('starts on the schedule with the four games', async () => {
    const n = await night();
    assert.equal(n.showing, 'home');
    assert.deepEqual(n.apps.map((a) => a.key), ['races', 'traitors', 'bingo', 'karaoke', 'jukebox']);
    assert.equal(n.schedule.length, 4);
    assert.equal(n.currentItem, null);
  });

  it('serves the main screen and host panel on the night address only', async () => {
    const title = (url: string, host?: string) => new Promise<string>((resolve, reject) => {
      get(base + url, { headers: host ? { Host: host } : {} }, (res) => {
        let html = '';
        res.on('data', (c) => { html += c; });
        res.on('end', () => resolve(html.trim()));
      }).on('error', reject);
    });
    assert.match((await title('/', 'night.example.app'))!, /^night tv$/);
    assert.match((await title('/admin/', 'night.example.app'))!, /^night host$/);
    assert.match((await title('/'))!, /^bingo home$/);
    assert.match((await title('/admin/'))!, /^bingo admin$/);
    assert.match((await title('/night/'))!, /^night tv$/);
    assert.match((await title('/', 'jukebox.example.app'))!, /^jukebox tv$/);
    assert.match((await title('/admin/', 'jukebox.example.app'))!, /^jukebox controls$/);
    assert.match((await title('/jukebox/admin/'))!, /^jukebox controls$/);
  });

  it('needs the password to switch', async () => {
    assert.equal((await call('POST', '/api/night/show', { showing: 'bingo' }, false)).status, 401);
    assert.equal((await night()).showing, 'home');
  });

  it('switches the TV and ticks the schedule', async () => {
    clock += 1000;
    const item = (await night()).schedule[1];
    const r = await call('POST', '/api/night/show', { showing: item.app, itemId: item.id });
    assert.equal(r.status, 200);
    const n = await night();
    assert.equal(n.showing, 'traitors');
    assert.equal(n.currentItem, item.id);
    assert.equal(n.seq, 1);
    assert.equal(n.changedAt, clock);
    assert.equal((await call('POST', '/api/night/show', { showing: 'nope' })).status, 404);
    await call('POST', '/api/night/show', { showing: 'home' });
    assert.equal((await night()).currentItem, item.id, 'going back to the schedule keeps the ticks');
  });

  it('keeps every game awake while a screen is open', async () => {
    visits.length = 0;
    const open = async () => {
      const ctl = new AbortController();
      const res = await fetch(`${base}/api/night/stream`, { signal: ctl.signal });
      await res.body!.getReader().read();
      ctl.abort();
    };
    await open();
    const hosts = visits.map((v) => new URL(v).hostname.split('.')[0]).sort();
    assert.deepEqual(hosts, ['bingo', 'karaoke', 'races', 'traitors'], 'the jukebox lives at the bingo address');
    await open();
    assert.equal(visits.length, 4, 'a second screen does not ask again straight away');
    clock += 5 * 60_000;
    await open();
    assert.equal(visits.length, 8);
  });

  it('checks the games and the bingo sound before the show', async () => {
    assert.equal((await call('GET', '/api/night/check', undefined, false)).status, 401);
    const check = async () => (await call('GET', '/api/night/check')).body as unknown as NightCheck;
    let c = await check();
    assert.deepEqual(c.apps.map((a) => [a.key, a.ok]), [['races', true], ['traitors', false], ['bingo', true], ['karaoke', false], ['jukebox', true]]);
    assert.match(c.apps[3].error!, /503/);
    const total = c.songs.needed;
    assert.ok(total >= 30);
    assert.equal(c.songs.missing.length, total);
    assert.deepEqual(c.calls, { hostOn: false, needed: 90, missing: [], error: false });

    const media = new LocalMediaStore(dir);
    const song = app.db.songs.find((s) => app.db.rounds.some((r) => r.type === 'music' && r.list === s.list))!;
    await media.putObject(`songs/${song.fileName}`, Buffer.alloc(10));
    await media.putObject('audio/call-1.mp3', Buffer.alloc(10));
    const audio = (file: string) => ({ text: 'x', audio: { path: `audio/${file}`, text: 'x', voiceId: 'v', modelId: 'm', bytes: 10, at: 0 } });
    app.db.host.enabled = true;
    app.db.host.calls = { 1: audio('call-1.mp3'), 2: audio('gone.mp3') } as unknown as typeof app.db.host.calls;
    c = await check();
    assert.equal(c.songs.missing.length, total - 1);
    assert.equal(c.calls.missing.length, 89);
    assert.ok(c.calls.missing.includes(2), 'a recording whose file has gone counts as missing');
    app.db.host.enabled = false;
    app.db.host.calls = {};
  });

  it('tells screens straight away', async () => {
    const ctl = new AbortController();
    const res = await fetch(`${base}/api/night/stream`, { signal: ctl.signal });
    const reader = res.body!.getReader();
    let text = '';
    const read = async (want: string) => {
      while (!text.includes(want)) text += new TextDecoder().decode((await reader.read()).value);
    };
    await read('"showing":"home"');
    await call('POST', '/api/night/show', { showing: 'karaoke' });
    await read('"showing":"karaoke"');
    ctl.abort();
  });

  it('saves an edited schedule and refuses bad addresses', async () => {
    const n = await night();
    const schedule = [{ id: 'a', time: '6:30', title: 'Buffet', note: '', app: null }, ...n.schedule, { id: 'z', time: '', title: 'Mystery', note: '', app: 'gone' }];
    assert.equal((await call('PUT', '/api/night', { title: 'Our Night', schedule })).status, 200);
    const m = await night();
    assert.equal(m.title, 'Our Night');
    assert.equal(m.schedule[0].title, 'Buffet');
    assert.equal(m.schedule.at(-1)!.app, null, 'a game that does not exist is dropped from the line');
    const bad = await call('PUT', '/api/night', { apps: [{ ...n.apps[0], display: 'javascript:alert(1)' }] });
    assert.equal(bad.status, 400);
    assert.equal((await night()).apps.length, 5);
  });

  it('goes back to the schedule if the game on the TV is removed, and survives a restart', async () => {
    const n = await night();
    assert.equal(n.showing, 'karaoke');
    await call('PUT', '/api/night', { apps: n.apps.filter((a) => a.key !== 'karaoke') });
    assert.equal((await night()).showing, 'home');
    await app.close(); server.close();
    await start();
    const again = await night();
    assert.equal(again.title, 'Our Night');
    assert.equal(again.apps.length, 4, 'the removed game stays removed');
  });
});
