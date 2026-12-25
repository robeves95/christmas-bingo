import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { NightApp, NightState } from '../../../shared/types.ts';
import { Snow } from '../display/Snow.tsx';
import '../shared/base.css';
import { useFeed, useServerNow } from '../shared/live.ts';
import { useWakeLock } from '../shared/wake.ts';
import './night.css';

const W = 1920;
const H = 1080;
const params = new URLSearchParams(location.search);

/** The game's TV page, told to start by itself (the click on this page already allowed sound). */
function tvAddress(app: NightApp): string {
  try {
    const u = new URL(app.display, location.href);
    u.searchParams.set('autostart', '1');
    return u.toString();
  } catch { return app.display; }
}

/** A short run of sleigh bells for the changeover. */
function jingle() {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    [0, 0.16, 0.32, 0.56, 0.72, 0.88].forEach((at, i) => {
      for (const f of [2637, 3520, 4186]) {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = 'triangle';
        o.frequency.value = f * (i % 3 === 2 ? 1.12 : 1);
        g.gain.setValueAtTime(0.0001, ctx.currentTime + at);
        g.gain.exponentialRampToValueAtTime(0.06, ctx.currentTime + at + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + at + 0.22);
        o.connect(g).connect(ctx.destination);
        o.start(ctx.currentTime + at);
        o.stop(ctx.currentTime + at + 0.25);
      }
    });
    setTimeout(() => void ctx.close().catch(() => undefined), 2500);
  } catch { /* no sound is fine */ }
}

function Night() {
  const { value: night, online, offset } = useFeed<NightState>('/api/night/stream', '/api/night/state', 'night', (s) => s.serverTime);
  const [started, setStarted] = useState(params.has('autostart'));
  useWakeLock(started);
  const [scale, setScale] = useState(1);
  // What is actually on screen. It follows `night.showing`, but only swaps while the curtain is closed.
  const [shown, setShown] = useState<string | null>(null);
  const [curtain, setCurtain] = useState<{ label: string; emoji: string; sub: string; open: boolean } | null>(null);
  const seq = useRef<number | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  useLayoutEffect(() => {
    const fit = () => setScale(Math.min(window.innerWidth / W, window.innerHeight / H));
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);

  useEffect(() => {
    if (!night) return;
    const target = night.showing;
    const app = night.apps.find((a) => a.key === target);
    // First load, or a page opened long after the switch: go straight there.
    const fresh = Date.now() + offset.current - night.changedAt < 15_000;
    if (seq.current === null || !fresh || !started) {
      seq.current = night.seq;
      setShown(target);
      return;
    }
    if (night.seq === seq.current) { if (shown === null) setShown(target); return; }
    seq.current = night.seq;
    timers.current.forEach(clearTimeout);
    jingle();
    setCurtain({
      emoji: app?.emoji ?? '🎄', label: app?.name ?? night.title,
      sub: app ? 'Coming up now' : 'Back to the schedule', open: false,
    });
    timers.current = [
      setTimeout(() => setShown(target), 800), // curtain is closed: swap behind it
      setTimeout(() => setCurtain((c) => c && { ...c, open: true }), 3200),
      setTimeout(() => setCurtain(null), 4100),
    ];
  }, [night?.seq, night?.showing, started]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);

  const start = () => setStarted(true);
  const app = night?.apps.find((a) => a.key === shown) ?? null;

  return (
    <div className={`nt ${started ? 'nt-live' : ''}`} onClick={started ? undefined : start} onKeyDown={started ? undefined : start} tabIndex={0}>
      {app && started && (
        <iframe key={app.key} className="nt-frame" src={tvAddress(app)} title={app.name}
          allow="autoplay; fullscreen; encrypted-media; picture-in-picture; screen-wake-lock" />
      )}
      {night && (!app || !started) && (
        <div className="nt-stage" style={{ '--s': scale } as CSSProperties}>
          <Home night={night} offset={offset} />
        </div>
      )}
      {curtain && (
        <div className={`nt-curtain ${curtain.open ? 'open' : ''}`}>
          <i className="l" /><i className="r" />
          <div className="nt-curtain-card">
            <span className="e">{curtain.emoji}</span>
            <small>{curtain.sub}</small>
            <strong>{curtain.label}</strong>
          </div>
        </div>
      )}
      {!started && <div className="nt-start"><span>Click anywhere to start the night</span><small>Browsers only allow sound after a click</small></div>}
      {started && !online && <div className="nt-offline">Reconnecting…</div>}
    </div>
  );
}

function Home({ night, offset }: { night: NightState; offset: { current: number } }) {
  const now = useServerNow(offset, 10_000);
  const at = night.schedule.findIndex((i) => i.id === night.currentItem);
  const next = night.schedule[at + 1] ?? null;
  const many = night.schedule.length > 5;
  return (
    <div className="nt-home">
      <Snow />
      <div className="nt-lights" aria-hidden>{Array.from({ length: 24 }, (_, i) => <i key={i} style={{ '--i': i } as CSSProperties} />)}</div>
      <header className="nt-head">
        <div>
          <h1>{night.title}</h1>
          {night.subtitle && <p>{night.subtitle}</p>}
        </div>
        <div className="nt-clock mono">{new Date(now).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</div>
      </header>
      <ol className={`nt-list ${many ? 'many' : ''}`}>
        {night.schedule.map((item, i) => {
          const app = night.apps.find((a) => a.key === item.app);
          const cls = i <= at ? 'done' : item === next ? 'next' : '';
          return (
            <li key={item.id} className={cls}>
              <span className="t mono">{item.time}</span>
              <span className="e">{i <= at ? '✓' : app?.emoji ?? '🎄'}</span>
              <span className="w"><strong>{item.title}</strong>{item.note && <em>{item.note}</em>}</span>
              {item === next && <b className="tag">Up next</b>}
            </li>
          );
        })}
        {!night.schedule.length && <li className="next"><span className="e">🎄</span><span className="w"><strong>The fun starts soon</strong></span></li>}
      </ol>
      {at >= night.schedule.length - 1 && night.schedule.length > 0 && <div className="nt-end">That's all, folks. Merry Christmas! 🎅</div>}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Night />);
