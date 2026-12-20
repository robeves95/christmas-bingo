// Small synthesised sound effects (no audio files): the bingo fanfare, the false-call buzzer,
// the pop of a ball and the riff behind a Bongo moment.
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
function kick(at: number) {
  const c = audio();
  if (!c) return;
  const o = c.createOscillator();
  const g = c.createGain();
  const t = c.currentTime + at;
  o.frequency.setValueAtTime(150, t);
  o.frequency.exponentialRampToValueAtTime(40, t + 0.15);
  g.gain.setValueAtTime(0.5, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
  o.connect(g).connect(c.destination);
  o.start(t);
  o.stop(t + 0.25);
}

export function playPop() { note(880, 0, 0.08, 'sine', 0.15); note(1320, 0.05, 0.1, 'sine', 0.1); }
export function playBuzzer() { note(110, 0, 0.5, 'sawtooth', 0.2); note(104, 0, 0.5, 'sawtooth', 0.2); }
export function playFanfare() {
  const seq: [number, number, number][] = [[523, 0, 0.14], [659, 0.14, 0.14], [784, 0.28, 0.14], [1047, 0.42, 0.5], [784, 0.62, 0.12], [1047, 0.74, 0.7]];
  for (const [f, at, len] of seq) { note(f, at, len, 'square', 0.12); note(f / 2, at, len, 'triangle', 0.12); }
}
/** Four bars of four-on-the-floor with a jingle-bells hook, for dancing to. Returns a stop function. */
export function playRave(seconds: number): () => void {
  const c = audio();
  if (!c) return () => {};
  const beat = 60 / 128;
  const hook = [659, 659, 659, 0, 659, 659, 659, 0, 659, 784, 523, 587, 659, 0, 0, 0];
  const timers: ReturnType<typeof setTimeout>[] = [];
  const bar = (n: number) => {
    for (let i = 0; i < 4; i++) kick(i * beat);
    for (let i = 0; i < 8; i++) {
      const f = hook[(n * 8 + i) % hook.length];
      if (f) note(f, i * beat / 2, beat / 2.2, 'sawtooth', 0.07);
      note(i % 2 ? 6000 : 8000, i * beat / 2 + beat / 4, 0.03, 'square', 0.02);
    }
  };
  const bars = Math.floor(seconds / (beat * 4));
  for (let n = 0; n < bars; n++) timers.push(setTimeout(() => bar(n), n * beat * 4 * 1000));
  return () => timers.forEach(clearTimeout);
}
