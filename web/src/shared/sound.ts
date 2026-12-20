// Small synthesised sound effects (no audio files): the bingo fanfare, the false-call buzzer,
// and the pop of a ball.
let ctx: AudioContext | null = null;
function audio(): AudioContext | null {
  try {
    ctx ??= new AudioContext();
    if (ctx.state === 'suspended') void ctx.resume();
    return ctx;
  } catch { return null; }
}
/** Call from a click so the browser lets us make sound later. */
export function unlockSound() { audio(); }

function note(freq: number, at: number, len: number, type: OscillatorType = 'square', vol = 0.12) {
  const c = audio();
  if (!c) return;
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = type;
  o.frequency.value = freq;
  const t = c.currentTime + at;
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(vol, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.001, t + len);
  o.connect(g).connect(c.destination);
  o.start(t);
  o.stop(t + len + 0.05);
}

export function playPop() { note(880, 0, 0.08, 'sine', 0.15); note(1320, 0.05, 0.1, 'sine', 0.1); }
export function playBuzzer() { note(110, 0, 0.5, 'sawtooth', 0.2); note(104, 0, 0.5, 'sawtooth', 0.2); }
export function playFanfare() {
  const seq: [number, number, number][] = [[523, 0, 0.14], [659, 0.14, 0.14], [784, 0.28, 0.14], [1047, 0.42, 0.5], [784, 0.62, 0.12], [1047, 0.74, 0.7]];
  for (const [f, at, len] of seq) { note(f, at, len, 'square', 0.12); note(f / 2, at, len, 'triangle', 0.12); }
}
