import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { HostView, Overview, PublicState, Ticket } from '../shared/types.ts';
import { createApp } from './app.ts';
import { FileStore, LocalMediaStore } from './store/file.ts';

// A stand-in for ElevenLabs: remembers every line it was asked to speak.
const spoken: string[] = [];
const eleven = createServer((req, res) => {
  if (req.url?.startsWith('/v2/voices')) { res.setHeader('Content-Type', 'application/json'); res.end('{"voices":[]}'); return; }
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    spoken.push((JSON.parse(body) as { text: string }).text);
    res.setHeader('Content-Type', 'audio/mpeg');
    res.end(Buffer.concat([Buffer.from('ID3'), Buffer.alloc(2000)]));
  });
});

let dir = '';
let base = '';
let token = '';
let clock = 1_000_000;
let app: Awaited<ReturnType<typeof createApp>>;
let server: ReturnType<Awaited<ReturnType<typeof createApp>>['app']['listen']>;

async function call<T = Record<string, unknown>>(method: string, url: string, body?: unknown): Promise<{ status: number; body: T }> {
  const res = await fetch(base + url, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) as T };
}
const hostView = async () => (await call<HostView>('GET', '/api/admin/host')).body;
const publicState = async () => (await (await fetch(`${base}/api/public/state`)).json()) as PublicState;
async function until(what: string, ok: () => Promise<boolean>) {
  for (let i = 0; i < 100; i++) { if (await ok()) return; await new Promise((r) => setTimeout(r, 20)); }
  assert.fail(`timed out waiting for ${what}`);
}
/** Draw until someone can win, then call bingo for them. */
async function winFor(): Promise<string> {
  for (let i = 0; i < 90; i++) {
    const ov = (await call<Overview>('GET', '/api/admin/overview')).body;
    const w = ov.players.find((p) => p.toGo === 0);
    if (w) {
      assert.equal((await call('POST', '/api/control/award', { ticketId: w.id })).status, 200);
      return w.name!;
    }
    clock += 1000;
    await call('POST', '/api/control/draw');
  }
  return assert.fail('nobody won');
}

before(async () => {
  eleven.listen(0);
  process.env.ELEVENLABS_BASE = `http://127.0.0.1:${(eleven.address() as AddressInfo).port}`;
  dir = await mkdtemp(path.join(tmpdir(), 'bingo-host-'));
  app = await createApp({ store: new FileStore(dir), media: new LocalMediaStore(dir), password: 'pw', secret: 's', now: () => clock });
  server = app.app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  token = (await call<{ token: string }>('POST', '/api/auth/login', { password: 'pw' })).body.token;
});
after(async () => {
  await app.close();
  server.close();
  eleven.close();
  delete process.env.ELEVENLABS_BASE;
  await rm(dir, { recursive: true, force: true });
});

describe('Virtual Host: winners', () => {
  let tickets: Ticket[] = [];

  it('drafts a winner line for each prize and for a tie, ending before the name', async () => {
    assert.equal((await call('PUT', '/api/admin/host', { apiKey: 'k', enabled: true, voiceId: 'v1', voiceName: 'Host' })).status, 200);
    const h = await hostView();
    const wins = h.items.filter((i) => i.group === 'Winners');
    assert.deepEqual(wins.map((i) => i.target), ['win:line', 'win:twoLines', 'win:house', 'win:tie']);
    assert.ok(wins.every((i) => /\.\.\.$/.test(i.text)));
    for (const i of wins) assert.equal((await call('POST', '/api/admin/host/generate', { target: i.target })).status, 200);
  });

  it('makes no name clips until the first round starts', async () => {
    tickets = (await call<{ tickets: Ticket[] }>('POST', '/api/tickets', { count: 2 })).body.tickets;
    await call('POST', `/api/play/${tickets[0].code}/join`, { name: 'Rob' });
    await call('POST', `/api/play/${tickets[1].code}/join`, { name: 'Jean' });
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual((await hostView()).names, { ready: 0, total: 2, busy: false, error: null });
    assert.ok(!spoken.some((t) => /Rob|Jean/.test(t)));
  });

  it('makes every name once sales close, and remakes one that is corrected', async () => {
    assert.equal((await call('POST', '/api/control/advance', { expect: 'lobby' })).status, 200);
    await until('name clips', async () => (await hostView()).names.ready === 2);
    assert.deepEqual(spoken.filter((t) => /Rob|Jean/.test(t)).sort(), ['[excited] Jean!', '[excited] Rob!']);
    assert.equal((await call('PUT', `/api/tickets/${tickets[1].id}`, { name: 'Jeanette' })).status, 200);
    await until('the corrected name', async () => spoken.includes('[excited] Jeanette!') && (await hostView()).names.ready === 2);
  });

  it('announces a win at once: the winner line, then the name clip', async () => {
    await call('POST', '/api/control/advance', { expect: 'intro' });
    await call('POST', '/api/control/auto', { on: false });
    const before = spoken.length;
    const name = await winFor();
    const s = await publicState();
    assert.equal(s.phase, 'bingo');
    assert.equal(s.host.cue!.urls.length, 2);
    assert.match(s.host.cue!.urls[0], /win-line/);
    assert.match(s.host.cue!.urls[1], /name-/);
    assert.equal(spoken.length, before, `nothing was generated for ${name}'s win`);
  });

  it('falls back to a line made on the spot when a clip is out of date', async () => {
    await call('POST', '/api/control/resolve');
    await call('PUT', '/api/admin/host/script', { target: 'win:house', text: 'Full house for...' });
    await call('PUT', '/api/admin/host/script', { target: 'win:twoLines', text: 'Two lines for...' });
    const before = spoken.length;
    await winFor();
    await until('the live line', async () => spoken.length > before);
    assert.match(spoken[spoken.length - 1], /Bingo! (Rob|Jeanette) has/);
  });
});
