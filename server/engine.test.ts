import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { dealCard, SHAPE, toGo } from '../shared/cards.ts';
import type { Ticket } from '../shared/types.ts';
import {
  advance, autoStep, calledSet, claimBingo, cleanRounds, currentRound, draw, emptyDB, nextCallAt, pot, prizeAmounts,
  publicState, resolve, RuleError, stageKind, type DB,
} from './engine.ts';

/** A repeatable random source, so a failing test fails the same way twice. */
function seeded(seed = 1) {
  let s = seed;
  return () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; };
}
function night(players = 6): DB {
  const db = emptyDB();
  for (let i = 1; i <= players; i++) {
    const t: Ticket = { id: `t${i}`, no: i, code: `CODE${i}`, name: `Player ${i}`, joinedAt: i, createdAt: i, voided: false, clientId: null };
    db.tickets.push(t);
  }
  return db;
}
/** Calls until someone can win the current prize, then has every such player call bingo. */
function playToBingo(db: DB, rng: () => number, now: { t: number }) {
  const r = currentRound(db)!;
  for (;;) {
    const kind = stageKind(r)!;
    const winners = Object.keys(r.cards).filter((id) => toGo(r.cards[id], r.type, calledSet(r), kind) === 0);
    if (winners.length) {
      for (const id of winners) assert.deepEqual(claimBingo(db, id, now.t, rng).ok, true);
      return winners;
    }
    now.t += 1000;
    draw(db, now.t, rng);
  }
}

describe('cards', () => {
  it('deals a proper 90-ball ticket', () => {
    const rng = seeded(7);
    for (let i = 0; i < 200; i++) {
      const c = dealCard('classic', [], rng);
      assert.equal(c.length, 27);
      assert.equal(c.filter(Boolean).length, 15);
      assert.equal(new Set(c.filter(Boolean)).size, 15);
      for (let r = 0; r < 3; r++) assert.equal(c.slice(r * 9, r * 9 + 9).filter(Boolean).length, 5, 'five a row');
      for (let col = 0; col < 9; col++) {
        const vals = [0, 1, 2].map((r) => c[r * 9 + col]).filter(Boolean);
        assert.ok(vals.length >= 1, 'no empty column');
        assert.deepEqual(vals, [...vals].sort((a, b) => a - b), 'rising down the column');
        for (const v of vals) assert.equal(Math.min(8, Math.floor(v / 10)), col, `${v} is in the right column`);
      }
    }
  });

  it('deals music and speed cards from the pool without repeats', () => {
    const pool = Array.from({ length: 30 }, (_, i) => i + 101);
    const m = dealCard('music', pool, seeded(3));
    assert.equal(m.length, 15);
    assert.equal(new Set(m).size, 15);
    assert.ok(m.every((n) => pool.includes(n)));
    assert.equal(dealCard('speed', pool, seeded(3)).length, 9);
  });

  it('counts what is still needed for each prize', () => {
    const card = [1, 2, 3, 4, 5, 6, 7, 8, 9]; // speed: 3 x 3
    assert.equal(toGo(card, 'speed', new Set(), 'line'), 3);
    assert.equal(toGo(card, 'speed', new Set([4, 5]), 'line'), 1);
    assert.equal(toGo(card, 'speed', new Set([4, 5, 6]), 'line'), 0);
    assert.equal(toGo(card, 'speed', new Set([4, 5, 6, 1]), 'twoLines'), 2);
    assert.equal(toGo(card, 'speed', new Set([4, 5, 6, 1]), 'house'), 5);
    assert.equal(toGo(card, 'speed', new Set(card), 'house'), 0);
    // Blanks on a classic ticket never count against a line.
    const classic = dealCard('classic', [], seeded(5));
    assert.equal(toGo(classic, 'classic', new Set(classic.slice(0, 9).filter(Boolean)), 'line'), 0);
  });
});

describe('the pot', () => {
  it('splits by share, rounds down and puts the leftovers on the last prize', () => {
    const db = night(13); // 13 x £2 = £26
    assert.deepEqual(pot(db), { gross: 2600, charity: 0, prizes: 2600 });
    const a = prizeAmounts(db);
    assert.deepEqual(a.get('r1'), [100, 300]); // 5% -> £1.30 -> £1; 15% -> £3.90 -> £3
    assert.deepEqual(a.get('r2'), [100, 200, 400]);
    const all = [...a.values()].flat().reduce((x, y) => x + y, 0);
    assert.equal(all, 2600, 'every penny is given out');
  });

  it('takes the charity cut first and ignores cancelled tickets', () => {
    const db = night(10);
    db.tickets[0].voided = true;
    db.config.charityPct = 50;
    assert.deepEqual(pot(db), { gross: 1800, charity: 900, prizes: 900 });
  });
});

describe('a night', () => {
  it('needs a ticket before it can start', () => {
    assert.throws(() => advance(emptyDB(), 1), RuleError);
  });

  it('deals every ticket a card and hides a song until its clip has played', () => {
    const db = night(4);
    const rng = seeded(11);
    advance(db, 1000, rng);
    assert.equal(db.meta.phase, 'intro');
    const r = currentRound(db)!;
    assert.equal(r.type, 'music');
    assert.equal(Object.keys(r.cards).length, 4);
    assert.equal(r.sequence.length, 30);
    advance(db, 2000, rng);
    assert.equal(db.meta.phase, 'playing');
    assert.equal(nextCallAt(db, r), 5000, 'the first call waits three seconds');
    assert.equal(autoStep(db, 4000, rng), null);
    assert.equal(autoStep(db, 5000, rng), 'call');
    let s = publicState(db, 6000);
    assert.equal(s.round!.call!.title, null, 'still playing: no title');
    assert.equal(s.round!.called[0].title, null);
    s = publicState(db, 5000 + 20_000);
    assert.ok(s.round!.call!.title, 'revealed after 20 seconds');
    assert.equal(nextCallAt(db, r), 5000 + 25_000, 'clip + gap');
  });

  it('shames a false call and stops the round for a real one', () => {
    const db = night(5);
    const rng = seeded(21);
    const now = { t: 10_000 };
    advance(db, 1, rng); advance(db, 2, rng);
    db.config.moments = false;
    draw(db, now.t, rng);
    const bad = claimBingo(db, 't1', now.t, rng);
    assert.equal(bad.ok, false);
    assert.equal(db.meta.phase, 'playing');
    assert.equal(db.meta.flash?.name, 'Player 1');
    const winners = playToBingo(db, rng, now);
    assert.equal(db.meta.phase, 'bingo');
    const s = publicState(db, now.t);
    assert.equal(s.round!.claim!.kind, 'line');
    assert.equal(s.round!.claim!.winners.length, winners.length);
    assert.equal(s.flash, null, 'the false call is forgotten');
    resolve(db, now.t);
    assert.equal(db.meta.phase, 'playing');
    assert.equal(stageKind(currentRound(db)!), 'house');
    assert.equal(nextCallAt(db, currentRound(db)!)! >= now.t + 5000, true, 'a breather after a win');
  });

  it('lets the dance-off winner take the whole prize', () => {
    const db = night(2);
    const rng = seeded(4);
    advance(db, 1, rng); advance(db, 2, rng);
    const r = currentRound(db)!;
    r.cards.t2 = [...r.cards.t1]; // identical cards: they win together
    playToBingo(db, rng, { t: 100 });
    assert.equal(r.claim!.ticketIds.length, 2);
    resolve(db, 200, 't2');
    assert.deepEqual(r.wins[0].ticketIds, ['t2']);
    assert.equal(r.wins[0].amountEach, prizeAmounts(db).get('r1')![0]);
  });

  it('plays all four rounds to the finale and pays out exactly the pot', () => {
    const db = night(30);
    const rng = seeded(99);
    const now = { t: 1000 };
    advance(db, now.t, rng);
    let guard = 0;
    while (db.meta.phase !== 'finale') {
      assert.ok(++guard < 100, 'the night ends');
      if (db.meta.phase === 'intro') advance(db, now.t, rng);
      else if (db.meta.phase === 'playing') playToBingo(db, rng, now);
      else if (db.meta.phase === 'bingo') {
        // Sometimes split, sometimes dance off.
        const ids = currentRound(db)!.claim!.ticketIds;
        resolve(db, now.t, ids.length > 1 && guard % 2 ? ids[0] : undefined);
      } else advance(db, now.t, rng);
    }
    assert.ok(db.rounds.every((r) => r.status === 'done'));
    assert.equal(db.rounds.reduce((n, r) => n + r.wins.length, 0), 8, 'eight prizes won');
    const paid = db.rounds.flatMap((r) => r.wins).reduce((n, w) => n + w.amountEach * w.ticketIds.length, 0);
    assert.ok(paid <= 6000 && paid > 6000 - 30, `paid ${paid} of 6000 (pence lost only to splitting)`);
    const s = publicState(db, now.t);
    assert.equal(s.round, null);
    assert.ok(s.rounds.every((r) => r.prizes.every((p) => p.winners.length > 0)));
  });

  it('fires Bongo moments instead of a call, and waits for them', () => {
    const db = night(3);
    const rng = seeded(8);
    advance(db, 1, rng); advance(db, 2, rng);
    const r = currentRound(db)!;
    assert.equal(r.momentAt.length, 2);
    r.momentAt = [1];
    assert.equal(draw(db, 10_000, rng), 'moment');
    assert.equal(r.drawn, 0);
    assert.ok(publicState(db, 10_001).moment);
    assert.equal(autoStep(db, 20_000, rng), null, 'still dancing');
    assert.equal(autoStep(db, 25_000, rng), 'call');
    assert.equal(publicState(db, 25_001).moment, null);
  });
});

describe('editing rounds', () => {
  it('keeps ids, forces speed rounds to full house only and insists on a full house', () => {
    const db = emptyDB();
    let n = 0;
    const out = cleanRounds([
      { id: 'r1', name: ' Songs ', type: 'music', list: 'party', pace: 4, prizes: [{ kind: 'house', share: 10 }, { kind: 'line', share: 5, bonus: 'a sprout' }] },
      { name: '', type: 'speed', prizes: [{ kind: 'line', share: 5 }, { kind: 'house', share: 20 }] },
    ], db, () => `new${++n}`);
    assert.equal(out[0].id, 'r1');
    assert.equal(out[0].name, 'Songs');
    assert.deepEqual(out[0].prizes.map((p) => p.kind), ['line', 'house'], 'prizes are put in playing order');
    assert.equal(out[1].id, 'new1');
    assert.equal(out[1].name, 'Round 2');
    assert.deepEqual(out[1].prizes.map((p) => p.kind), ['house']);
    assert.throws(() => cleanRounds([{ type: 'classic', prizes: [{ kind: 'line', share: 5 }] }], db, () => 'x'), /full house/);
    assert.throws(() => cleanRounds([{ type: 'music', list: 'nope', prizes: [{ kind: 'house', share: 5 }] }], db, () => 'x'), /playlist/);
    assert.equal(SHAPE.music.rows * SHAPE.music.cols, 15);
  });
});
