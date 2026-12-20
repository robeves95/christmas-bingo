// Bingo cards: how they are laid out, dealt and checked. Used by the server (the truth) and by the
// phones (to light the BINGO button from the player's own dabs).
import type { PrizeKind, RoundType } from './types.ts';

export const SHAPE: Record<RoundType, { rows: number; cols: number }> = {
  music: { rows: 5, cols: 3 },
  classic: { rows: 3, cols: 9 },
  speed: { rows: 3, cols: 3 },
};
export const SPEED_BALLS = 30;
export const CLASSIC_BALLS = 90;

export type Rng = () => number;

export function shuffle<T>(list: readonly T[], rng: Rng = Math.random): T[] {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** A UK 90-ball ticket: 3 rows of 9, five numbers a row, column c holds c*10..c*10+9 in rising order. */
function classicCard(rng: Rng): number[] {
  // Which columns each row uses: five of the nine, and every column used at least once.
  let layout: number[][];
  do {
    layout = [0, 1, 2].map(() => shuffle([0, 1, 2, 3, 4, 5, 6, 7, 8], rng).slice(0, 5));
  } while (![0, 1, 2, 3, 4, 5, 6, 7, 8].every((c) => layout.some((row) => row.includes(c))));
  const cells = new Array<number>(27).fill(0);
  for (let c = 0; c < 9; c++) {
    const lo = c === 0 ? 1 : c * 10;
    const hi = c === 8 ? 90 : c * 10 + 9;
    const range = Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);
    const rows = [0, 1, 2].filter((r) => layout[r].includes(c));
    const picks = shuffle(range, rng).slice(0, rows.length).sort((a, b) => a - b);
    rows.forEach((r, i) => { cells[r * 9 + c] = picks[i]; });
  }
  return cells;
}

/** Deals one card. `pool` is the items a music or speed card is drawn from. */
export function dealCard(type: RoundType, pool: readonly number[], rng: Rng = Math.random): number[] {
  if (type === 'classic') return classicCard(rng);
  const { rows, cols } = SHAPE[type];
  return shuffle(pool, rng).slice(0, rows * cols);
}

/** How many more cells this card needs for the prize, counting only cells in `have`. */
export function toGo(cells: readonly number[], type: RoundType, have: ReadonlySet<number>, kind: PrizeKind): number {
  const { rows, cols } = SHAPE[type];
  const missing: number[] = [];
  for (let r = 0; r < rows; r++) {
    let m = 0;
    for (let c = 0; c < cols; c++) {
      const v = cells[r * cols + c];
      if (v && !have.has(v)) m++;
    }
    missing.push(m);
  }
  missing.sort((a, b) => a - b);
  if (kind === 'line') return missing[0];
  if (kind === 'twoLines') return missing[0] + (missing[1] ?? 0);
  return missing.reduce((a, b) => a + b, 0);
}

/** Row indexes that are complete (for highlighting). */
export function fullRows(cells: readonly number[], type: RoundType, have: ReadonlySet<number>): number[] {
  const { rows, cols } = SHAPE[type];
  const out: number[] = [];
  for (let r = 0; r < rows; r++) {
    let ok = true;
    for (let c = 0; c < cols; c++) {
      const v = cells[r * cols + c];
      if (v && !have.has(v)) ok = false;
    }
    if (ok) out.push(r);
  }
  return out;
}
