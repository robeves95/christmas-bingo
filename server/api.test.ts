import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { toGo } from '../shared/cards.ts';
import type { Overview, PlayerView, PublicState, Ticket } from '../shared/types.ts';
import { createApp } from './app.ts';
import { FileStore, LocalMediaStore } from './store/file.ts';

let dir = '';
let base = '';
let token = '';
let clock = 1_000_000;
let app: Awaited<ReturnType<typeof createApp>>;
let server: ReturnType<Awaited<ReturnType<typeof createApp>>['app']['listen']>;

async function call<T = Record<string, unknown>>(method: string, url: string, body?: unknown, raw?: Buffer): Promise<{ status: number; body: T }> {
  const res = await fetch(base + url, {
    method,
    headers: { ...(raw ? { 'Content-Type': 'audio/mpeg' } : { 'Content-Type': 'application/json' }), Authorization: `Bearer ${token}` },
    body: raw ? new Uint8Array(raw) : body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) as T };
}
const overview = async () => (await call<Overview>('GET', '/api/admin/overview')).body;

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'bingo-'));
  app = await createApp({
    store: new FileStore(dir), media: new LocalMediaStore(dir), password: 'pw', secret: 's',
    publicUrl: 'https://bingo.example.test', now: () => clock,
  });
  server = app.app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  token = (await call<{ token: string }>('POST', '/api/auth/login', { password: 'pw' })).body.token;
});
after(async () => {
  await app.close();
  server.close();
  await rm(dir, { recursive: true, force: true });
});

describe('API', () => {
  let tickets: Ticket[] = [];

  it('keeps admin behind the password', async () => {
    const res = await fetch(`${base}/api/admin/overview`);
    assert.equal(res.status, 401);
    assert.equal((await call('POST', '/api/auth/login', { password: 'nope' })).status, 401);
  });

  it('sells tickets once per sale id, with a link for the QR code', async () => {
    const a = await call<{ tickets: Ticket[]; joinBase: string }>('POST', '/api/tickets', { count: 3, clientId: 'sale-1' });
    assert.equal(a.status, 200);
    assert.equal(a.body.tickets.length, 3);
    assert.equal(a.body.joinBase, 'https://bingo.example.test');
    assert.match(a.body.tickets[0].code, /^[2-9A-Z]{6}$/);
    const again = await call<{ tickets: Ticket[] }>('POST', '/api/tickets', { count: 3, clientId: 'sale-1' });
    assert.deepEqual(again.body.tickets.map((t) => t.id), a.body.tickets.map((t) => t.id), 'a retry never sells twice');
    tickets = a.body.tickets;
    const extra = await call<{ tickets: Ticket[] }>('POST', '/api/tickets', { count: 1 });
    assert.equal((await call('POST', `/api/tickets/${extra.body.tickets[0].id}/void`)).status, 200);
    const ov = await overview();
    assert.equal(ov.state.players.sold, 3);
    assert.equal(ov.state.pot.gross, 600);
    assert.equal((await fetch(`${base}/api/play/${extra.body.tickets[0].code}`)).status, 410, 'a cancelled ticket cannot play');
  });

  it('lets a phone join with a name, by ticket code', async () => {
    assert.equal((await fetch(`${base}/api/play/NOPE22`)).status, 404);
    assert.equal((await call('POST', `/api/play/${tickets[0].code}/join`, { name: ' ' })).status, 400);
    const names = ['Rob', 'Grandma  Jean', '<b>Sam</b>'];
    for (let i = 0; i < 3; i++) {
      const r = await call<PlayerView>('POST', `/api/play/${tickets[i].code.toLowerCase()}/join`, { name: names[i] });
      assert.equal(r.status, 200);
      assert.equal(r.body.me.ticketNo, tickets[i].no);
    }
    const s = (await (await fetch(`${base}/api/public/state`)).json()) as PublicState;
    assert.deepEqual(s.players.names, ['Rob', 'Grandma Jean', 'bSam/b']);
    assert.equal(s.phase, 'lobby');
  });

  it('accepts a song upload and knows which songs have files', async () => {
    const mp3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(2000)]);
    assert.equal((await call('PUT', '/api/admin/songs/1/file', undefined, Buffer.alloc(2000))).status, 400, 'not an MP3');
    const up = await call<{ songs: Overview['songs'] }>('PUT', '/api/admin/songs/1/file', undefined, mp3);
    assert.equal(up.status, 200);
    assert.equal(up.body.songs.find((s) => s.id === 1)!.ready, true);
    assert.equal(up.body.songs.find((s) => s.id === 2)!.ready, false);
    assert.equal(up.body.songs.length, 60);
  });

  it('closes sales when the first round starts and deals each phone a card', async () => {
    assert.equal((await call('POST', '/api/control/advance', { expect: 'lobby' })).status, 200);
    assert.equal((await call('POST', '/api/tickets', { count: 1 })).status, 409);
    assert.equal((await call('PUT', '/api/admin/rounds', { rounds: [] })).status, 409);
    const v = (await (await fetch(`${base}/api/play/${tickets[0].code}`)).json()) as PlayerView;
    assert.equal(v.state.phase, 'intro');
    assert.equal(v.me.card!.length, 15);
    assert.equal(v.state.round!.items!.length, 30);
    const amounts = v.state.rounds.flatMap((r) => r.prizes.map((p) => p.amount));
    assert.equal(amounts.reduce((a, b) => a + b, 0), 600, 'the prizes add up to the pot');
  });

  it('plays a round: dabs, a false call, a real bingo and undo', async () => {
    await call('POST', '/api/control/advance', { expect: 'intro' });
    await call('POST', '/api/control/auto', { on: false });
    const code = tickets[0].code;
    let v = (await (await fetch(`${base}/api/play/${code}`)).json()) as PlayerView;
    const roundId = v.me.roundId;
    const card = v.me.card!;

    const dab = await call<{ marks: number[] }>('POST', `/api/play/${code}/dab`, { roundId, n: card[0] });
    assert.deepEqual(dab.body.marks, [card[0]]);
    assert.equal((await call('POST', `/api/play/${code}/dab`, { roundId, n: 9999 })).status, 409, 'not on the card');
    await call('POST', `/api/play/${code}/dab`, { roundId, n: card[0], on: false });

    const bad = await call<{ ok: boolean }>('POST', `/api/play/${code}/bingo`, { roundId });
    assert.equal(bad.body.ok, false);
    let s = (await (await fetch(`${base}/api/public/state`)).json()) as PublicState;
    assert.equal(s.flash?.name, 'Rob');
    assert.equal((await call('POST', `/api/play/${code}/bingo`, { roundId })).status, 429, 'locked for a moment after a false call');
    clock += 11_000;

    // Call until Rob has a line.
    for (let i = 0; i < 80; i++) {
      const ov = await overview();
      const called = new Set(ov.state.round!.called.map((c) => c.n));
      if (toGo(card, 'music', called, 'line') === 0) break;
      clock += 1000;
      assert.equal((await call('POST', '/api/control/draw')).status, 200);
    }
    const ov = await overview();
    assert.equal(ov.players.find((p) => p.no === tickets[0].no)!.toGo, 0);
    assert.ok(ov.nowCalling);
    assert.equal(ov.state.round!.call!.title, null, 'the TV does not name a song while it plays');

    const good = await call<{ ok: boolean }>('POST', `/api/play/${code}/bingo`, { roundId });
    assert.equal(good.body.ok, true);
    s = (await (await fetch(`${base}/api/public/state`)).json()) as PublicState;
    assert.equal(s.phase, 'bingo');
    assert.deepEqual(s.round!.claim!.winners.map((w) => w.name), ['Rob']);

    assert.equal((await call('POST', '/api/control/resolve')).status, 200);
    v = (await (await fetch(`${base}/api/play/${code}`)).json()) as PlayerView;
    assert.equal(v.state.phase, 'playing');
    assert.equal(v.state.round!.stage, 'house');
    assert.equal(v.me.wins.length, 1);
    assert.equal(v.state.round!.prizes[0].winners[0], 'Rob');

    assert.equal((await call('POST', '/api/control/undo')).status, 200);
    s = (await (await fetch(`${base}/api/public/state`)).json()) as PublicState;
    assert.equal(s.phase, 'bingo', 'undo goes back to the bingo');
    const drawn = s.round!.drawn;
    assert.equal((await call('POST', '/api/control/undo')).status, 200);
    s = (await (await fetch(`${base}/api/public/state`)).json()) as PublicState;
    assert.equal(s.phase, 'playing', 'a second undo takes back the bingo itself');
    assert.equal(s.round!.drawn, drawn);
    assert.equal((await call<{ ok: boolean }>('POST', `/api/play/${code}/bingo`, { roundId })).body.ok, true);

    await call('POST', '/api/control/resolve');
  });

  it('undoes one automatic call at a time', async () => {
    const drawn = async () => (await overview()).state.round!.drawn;
    const before = await drawn();
    await call('POST', '/api/control/auto', { on: true });
    for (let want = before + 1; want <= before + 3; want++) {
      clock += 60_000;
      for (let i = 0; i < 40 && await drawn() < want; i++) await new Promise((r) => setTimeout(r, 50));
      assert.equal(await drawn(), want);
    }
    await call('POST', '/api/control/undo');
    assert.equal(await drawn(), before + 2);
    assert.equal((await overview()).state.auto, false, 'calling waits for the host after an undo');
    await call('POST', '/api/control/undo');
    await call('POST', '/api/control/undo');
    assert.equal(await drawn(), before);
  });

  it('lets admin call bingo for a player who has not noticed', async () => {
    const ov0 = await overview();
    assert.equal((await call('POST', '/api/control/award', { ticketId: ov0.players[1].id })).status, 409, 'not won yet');
    for (let i = 0; i < 80; i++) {
      const ov = await overview();
      if (ov.players.some((p) => p.toGo === 0)) break;
      clock += 1000;
      await call('POST', '/api/control/draw');
    }
    const ov = await overview();
    const winner = ov.players.find((p) => p.toGo === 0)!;
    assert.equal((await call('POST', '/api/control/award', { ticketId: winner.id })).status, 200);
    assert.equal((await overview()).state.phase, 'bingo');
    await call('POST', '/api/control/resolve');
    const end = await overview();
    assert.equal(end.state.phase, 'roundEnd');
    assert.equal(end.rounds[0].status, 'done');
  });

  it('drafts the host scripts, including ninety number calls', async () => {
    const h = await call<{ items: { target: string; text: string; status: string }[] }>('GET', '/api/admin/host');
    assert.equal(h.status, 200);
    assert.equal(h.body.items.filter((i) => i.target.startsWith('call:')).length, 90);
    assert.match(h.body.items.find((i) => i.target === 'call:88')!.text, /Two fat ladies\. 88\./);
    assert.match(h.body.items.find((i) => i.target === 'welcome')!.text, /Bongo Bingo/);
    assert.ok(h.body.items.every((i) => i.status === 'missing'));
  });

  it('survives a restart with the night where it was', async () => {
    await app.close();
    const again = await createApp({ store: new FileStore(dir), media: new LocalMediaStore(dir), password: 'pw', secret: 's', now: () => clock });
    assert.equal(again.db.meta.phase, 'roundEnd');
    assert.equal(again.db.tickets.length, 4);
    assert.equal(again.db.rounds.find((r) => r.id === 'r1')!.wins.length, 2);
    await again.close();
  });

  it('resets for another go', async () => {
    assert.equal((await call('POST', '/api/admin/reset', { confirm: 'no' })).status, 400);
    assert.equal((await call('POST', '/api/admin/reset', { confirm: 'RESET' })).status, 200);
    const ov = await overview();
    assert.equal(ov.phase, 'lobby');
    assert.equal(ov.players.length, 0);
    assert.ok(ov.rounds.every((r) => r.status === 'pending' && r.wins.length === 0));
  });
});
