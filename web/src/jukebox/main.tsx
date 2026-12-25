import '@fontsource/pacifico/latin-400.css';
import qrcode from 'qrcode-generator';
import { type CSSProperties, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { JUKE_LABEL, type JukeState, type JukeTrack } from '../../../shared/types.ts';
import { Snow } from '../display/Snow.tsx';
import '../shared/base.css';
import { useFeed } from '../shared/live.ts';
import { useWakeLock } from '../shared/wake.ts';
import './jukebox.css';
import { type YTPlayer, youtube } from './youtube.ts';

const W = 1920;
const H = 1080;
/** How long one song fades into the next. */
const FADE = 12;
/** YouTube shows the video's title over the first few seconds: the picture waits this long before it appears. */
const TITLE_GONE = 5;
const params = new URLSearchParams(location.search);
/** YouTube's error codes for a video that will never play here: a bad id, removed, or blocked by its owner. */
const NEVER = [2, 100, 101, 150];
/** Seconds without the song moving on before it is given up: buffering, and anything else (a long advert, perhaps). */
const STUCK = { buffering: 90, other: 180 };
const report = (what: 'ended' | 'failed', seq: number, code?: number) =>
  fetch(`/api/jukebox/${what}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ seq, code }), signal: AbortSignal.timeout(8000) }).catch(() => undefined);
/** Where phones go to pick a song: /pick on jukebox.<domain>, /jukebox/pick anywhere else. */
const pickUrl = `${location.origin}${location.pathname.startsWith('/jukebox') ? '/jukebox/pick' : '/pick'}`;

/** A1, A2 ... like the buttons on a real one. */
const code = (i: number) => (i < 0 ? '--' : `${String.fromCharCode(65 + (Math.floor(i / 10) % 26))}${(i % 10) + 1}`);

/** The arch of the cabinet, `d` pixels in from its edge, as an SVG path. */
function arch(d: number) {
  const [l, r, t, rx, ry] = [74 + d, 1846 - d, 36 + d, 430 - d, 262 - d];
  return `M ${l} ${H} V ${t + ry} A ${rx} ${ry} 0 0 1 ${l + rx} ${t} H ${r - rx} A ${rx} ${ry} 0 0 1 ${r} ${t + ry} V ${H}`;
}

function Jukebox() {
  const { value: state, online } = useFeed<JukeState>('/api/jukebox/stream', '/api/jukebox/state', 'jukebox', (s) => s.serverTime);
  const [started, setStarted] = useState(params.has('autostart'));
  useWakeLock(started);
  const [scale, setScale] = useState(1);
  const [progress, setProgress] = useState({ at: 0, of: 0 });
  const [front, setFront] = useState(0);
  const holders = [useRef<HTMLDivElement>(null), useRef<HTMLDivElement>(null)];
  // Two players, so one song can fade out while the next fades in.
  const players = useRef<(YTPlayer | null)[]>([null, null]);
  const ready = useRef([false, false]);
  const active = useRef(0);
  const loaded = useRef<number | null>(null); // the seq playing on the active player
  const reported = useRef<number | null>(null);
  const retried = useRef<number | null>(null); // the seq that has had its second chance after a hiccup
  const moved = useRef({ seq: -1, at: -1, when: 0 }); // when the song last moved on
  const fade = useRef<{ from: number; started: number } | null>(null);
  const reveal = useRef(false); // the new song's picture is still held back
  const live = useRef(state);
  live.current = state;

  useLayoutEffect(() => {
    const fit = () => setScale(Math.min(window.innerWidth / W, window.innerHeight / H));
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);

  const list = state ? state.lists[state.mode] : [];
  const now = list.find((t) => t.id === state?.nowId) ?? null;
  const next = list.find((t) => t.id === state?.nextId) ?? null;
  const later = state ? state.queue.filter((id) => id !== state.nextId && id !== state.nowId).map((id) => list.find((t) => t.id === id)).filter((t): t is JukeTrack => !!t) : [];

  /** Asks for the next song, and keeps asking until it comes: one lost message must not stop the music. */
  const tell = (what: 'ended' | 'failed', code?: number) => {
    const seq = loaded.current;
    if (seq === null || reported.current === seq) return;
    reported.current = seq;
    const send = async () => {
      if (loaded.current !== seq || !players.current[active.current]) return;
      // The server ignores a song ending while the jukebox is paused, so wait for play.
      if (live.current?.playing && live.current.seq === seq) await report(what, seq, code);
      setTimeout(() => void send(), 2500);
    };
    void send();
  };

  /** YouTube would not play it. A video that never will is skipped at once; a hiccup gets one more try first. */
  const failed = (code: number) => {
    const seq = loaded.current;
    if (NEVER.includes(code)) { tell('failed', code); return; }
    setTimeout(() => {
      const s = live.current;
      const track = s?.lists[s.mode].find((t) => t.id === s.nowId);
      if (!s || loaded.current !== seq || s.seq !== seq) return;
      if (retried.current !== seq && track) { retried.current = seq; players.current[active.current]?.loadVideoById(track.videoId); } else tell('failed', code);
    }, 4000);
  };

  /** Make the players match the jukebox: the right song, playing or paused, at the right volume. */
  const sync = () => {
    const s = live.current;
    if (!s || !ready.current[0] || !ready.current[1]) return;
    const cur = players.current[active.current]!;
    const target = s.volume[s.mode];
    const track = s.lists[s.mode].find((t) => t.id === s.nowId);
    if (!track) { cur.pauseVideo(); return; }
    if (loaded.current !== s.seq) {
      if (!s.playing) return; // nothing is loaded until the host presses play
      const first = loaded.current === null;
      const from = active.current;
      const to = first ? from : 1 - from;
      active.current = to;
      loaded.current = s.seq;
      const p = players.current[to]!;
      p.unMute();
      p.setVolume(first ? target : 0);
      p.loadVideoById(track.videoId);
      fade.current = first ? null : { from, started: performance.now() };
      // The old picture goes at once (before YouTube's end-of-video suggestions); the new one waits for its title to clear.
      reveal.current = true;
      setFront(-1);
      return;
    }
    if (!fade.current) cur.setVolume(target);
    const st = cur.getPlayerState();
    if (s.playing && (st === 2 || st === 5 || st === -1)) cur.playVideo();
    if (!s.playing && (st === 1 || st === 3)) { cur.pauseVideo(); if (fade.current) players.current[fade.current.from]?.pauseVideo(); }
  };

  useEffect(() => {
    if (!started) return;
    let gone = false;
    void youtube().then((YT) => {
      if (gone) return;
      holders.forEach((h, i) => {
        const el = document.createElement('div');
        h.current!.appendChild(el);
        players.current[i] = new YT.Player(el, {
          width: '100%', height: '100%',
          playerVars: { autoplay: 1, controls: 0, rel: 0, modestbranding: 1, iv_load_policy: 3, playsinline: 1, disablekb: 1, fs: 0, cc_load_policy: 0 },
          events: {
            onReady: () => { ready.current[i] = true; sync(); },
            onStateChange: ({ data }) => {
              // Captions off, whatever the viewer's own YouTube setting is.
              if (data === 1) { try { players.current[i]?.unloadModule?.('captions'); players.current[i]?.unloadModule?.('cc'); } catch { /* fine */ } }
              if (data === 0 && i === active.current) tell('ended');
            },
            onError: ({ data }) => { if (i === active.current) failed(data); },
          },
        });
      });
    });
    return () => { gone = true; ready.current = [false, false]; players.current.forEach((p) => p?.destroy()); players.current = [null, null]; };
  }, [started]);

  useEffect(sync, [state?.seq, state?.playing, state?.mode, state && state.volume[state.mode], state?.nowId]);

  // The crossfade itself, the progress bar, and asking for the next song a few seconds before this one ends.
  useEffect(() => {
    if (!started) return;
    const t = setInterval(() => {
      const s = live.current;
      const cur = players.current[active.current];
      if (!s || !cur || !ready.current[active.current]) return;
      const target = s.volume[s.mode];
      const f = fade.current;
      if (f) {
        const old = players.current[f.from];
        const k = s.playing ? Math.min(1, (performance.now() - f.started) / (FADE * 1000)) : 1;
        try {
          cur.setVolume(Math.round(target * Math.min(1, k * 1.4)));
          old?.setVolume(Math.round(target * (1 - k)));
          if (k >= 1) { old?.stopVideo(); fade.current = null; }
        } catch { /* a player went away */ }
      }
      try {
        const [at, of] = [cur.getCurrentTime() || 0, cur.getDuration() || 0];
        setProgress((p) => (Math.abs(p.at - at) >= 0.9 || p.of !== of ? { at, of } : p));
        const m = moved.current;
        const st = cur.getPlayerState();
        if (!s.playing || m.seq !== loaded.current || Math.abs(m.at - at) > 0.2) moved.current = { seq: loaded.current ?? -1, at, when: performance.now() };
        else if (loaded.current !== null && performance.now() - m.when > (st === 3 ? STUCK.buffering : STUCK.other) * 1000) tell('failed', 0);
        if (reveal.current && at >= TITLE_GONE && cur.getPlayerState() === 1) { reveal.current = false; setFront(active.current); }
        if (s.playing && s.nextId && of > FADE * 3 && of - at <= FADE && cur.getPlayerState() === 1) tell('ended');
      } catch { /* not ready */ }
    }, 200);
    const nudge = setInterval(sync, 1500);
    return () => { clearInterval(t); clearInterval(nudge); };
  }, [started]);

  const mode = state?.mode ?? 'dinner';
  const photoKey = state?.photos.map((p) => p.id).join(',') ?? '';
  const photos = useMemo(() => (photoKey ? photoKey.split(',').map((id) => `/api/jukebox/photo/${id}`) : []), [photoKey]);
  const playing = !!state?.playing && !!now;
  const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

  return (
    <div className={`jb ${started ? 'jb-live' : ''}`} onClick={started ? undefined : () => setStarted(true)} onKeyDown={started ? undefined : () => setStarted(true)} tabIndex={0}>
      <div className={`jb-stage mode-${mode} ${playing ? 'playing' : ''}`} style={{ '--s': scale } as CSSProperties}>
        <div className="jb-room" />
        {photos[0] && <div className="jb-backdrop" style={{ backgroundImage: `url(${photos[0]})` }} />}
        <Sign kind="flake" /><Sign kind="tree" />
        <div className="jb-cabinet" />
        <Neon />
        <Snow />

        <header className="jb-marquee">
          <Star />
          <h1><small>The</small> Fordyce Jukebox</h1>
          <div className="jb-sub">
            <Lights />
            <span className="jb-mode">{JUKE_LABEL[mode]}</span>
            <Lights flip />
          </div>
        </header>

        <Tube side="l" />
        <Tube side="r" />

        <div className="jb-screen">
          {holders.map((h, i) => <div key={i} className={`jb-video ${front === i ? 'front' : ''}`} ref={h} />)}
          {/* Always there: on top while nothing plays, and behind the videos as the card shown between songs. */}
          <div className={`jb-idle ${playing && started ? 'under' : ''}`}>
            <Slides photos={photos} />
            <span className="jb-note">♪</span>
            {playing && started ? (
              <>
                <strong>{now?.title}</strong>
                <small>{now?.artist}{state?.nowBy ? ` · ${state.nowBy}'s pick` : ''}</small>
              </>
            ) : (
              <>
                <strong>{!state ? 'Warming up…' : !list.length ? 'No songs yet' : now && !state.playing ? 'Paused' : 'Ready when you are'}</strong>
                <small>{!list.length ? 'Add some in the jukebox controls' : state?.guests ? 'Scan the code and pick the first song' : 'Press play in the jukebox controls'}</small>
              </>
            )}
          </div>
        </div>
        <div className="jb-trim">
          <span className="mono">{playing && progress.of ? mmss(progress.at) : '0:00'}</span>
          <div className="jb-bar"><i style={{ width: `${progress.of ? Math.min(100, (progress.at / progress.of) * 100) : 0}%` }} /></div>
          <span className="mono">{playing && progress.of ? mmss(progress.of) : '0:00'}</span>
        </div>

        <footer className="jb-deck">
          <Strip label="Now playing" track={now} tag={code(list.findIndex((t) => t.id === now?.id))} big by={state?.nowBy ?? null} />
          <div className="jb-nexts">
            <Strip label="Up next" track={next} tag={code(list.findIndex((t) => t.id === next?.id))} by={next && state && next.id in state.by ? state.by[next.id] : null} />
            <div className="jb-later mono">
              {later.length
                ? <>Then: {later.slice(0, 2).map((t) => t.title).join(' · ')}{later.length > 2 ? ` · +${later.length - 2} more` : ''}</>
                : state?.guests ? 'Your song could be next…' : ''}
            </div>
          </div>
          {state?.guests && <Coin />}
        </footer>
      </div>
      {!started && <div className="jb-start"><span>Click anywhere to switch the jukebox on</span><small>Browsers only allow sound after a click</small></div>}
      {started && !online && <div className="jb-offline">Reconnecting…</div>}
    </div>
  );
}

function Strip({ label, track, tag, big, by }: { label: string; track: JukeTrack | null; tag: string; big?: boolean; by: string | null }) {
  return (
    <div className={`jb-strip ${big ? 'big' : ''}`}>
      <div className="jb-strip-top"><b>{label}</b>{by !== null && <span>★ {by ? `${by}'s pick` : 'A request'}</span>}</div>
      <div className="jb-card" key={track?.id ?? 'none'}>
        <span className="jb-code mono">{tag}</span>
        <span className="jb-names">
          <strong>{track?.title ?? '—'}</strong>
          <em>{track?.artist ?? ''}</em>
        </span>
      </div>
    </div>
  );
}

/** The host's pictures behind the idle screen, one fading into the next. */
function Slides({ photos }: { photos: string[] }) {
  const [at, setAt] = useState(0);
  useEffect(() => {
    if (photos.length < 2) return;
    const t = setInterval(() => setAt((n) => n + 1), 11_000);
    return () => clearInterval(t);
  }, [photos.length]);
  return <>{photos.map((src, i) => <div key={src} className={`jb-photo ${at % photos.length === i ? 'on' : ''}`} style={{ backgroundImage: `url(${src})` }} />)}</>;
}

/** "Scan to pick a song": where the coin slot would be. */
function Coin() {
  const cells = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(pickUrl);
    qr.make();
    const n = qr.getModuleCount();
    const out: string[] = [];
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) out.push(`M${c} ${r}h1v1h-1z`);
    return { n, d: out.join('') };
  }, []);
  return (
    <div className="jb-coin">
      <svg viewBox={`-2 -2 ${cells.n + 4} ${cells.n + 4}`} shapeRendering="crispEdges"><rect x={-2} y={-2} width={cells.n + 4} height={cells.n + 4} fill="#fff" /><path d={cells.d} fill="#12060F" /></svg>
      <div><b>Pick a song</b><span>Scan with your phone</span></div>
    </div>
  );
}

/** The glowing bands of the arch, with a string of chasing bulbs between them. */
function Neon() {
  const path = useRef<SVGPathElement>(null);
  const [bulbs, setBulbs] = useState<{ x: number; y: number }[]>([]);
  useLayoutEffect(() => {
    const p = path.current!;
    const len = p.getTotalLength();
    const n = 46;
    setBulbs(Array.from({ length: n }, (_, i) => { const q = p.getPointAtLength(240 + ((len - 480) * i) / (n - 1)); return { x: q.x, y: q.y }; }));
  }, []);
  return (
    <svg className="jb-neon" viewBox={`0 0 ${W} ${H}`} aria-hidden>
      <defs>
        <filter id="jb-glow" x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="9" result="b" /><feGaussianBlur in="SourceGraphic" stdDeviation="22" result="c" />
          <feMerge><feMergeNode in="c" /><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge>
        </filter>
      </defs>
      <g filter="url(#jb-glow)" fill="none" strokeLinecap="round">
        <path className="band b1" d={arch(34)} strokeWidth={26} />
        <path className="band b3" d={arch(118)} strokeWidth={26} />
      </g>
      <g fill="none">
        <path d={arch(34)} stroke="#fff" strokeOpacity=".55" strokeWidth={5} />
        <path d={arch(118)} stroke="#fff" strokeOpacity=".55" strokeWidth={5} />
        <path ref={path} d={arch(76)} stroke="#1a0b10" strokeWidth={34} />
        <path d={arch(76)} stroke="#3b1a22" strokeWidth={4} strokeDasharray="2 10" />
      </g>
      {bulbs.map((b, i) => <circle key={i} className={`bulb c${i % 4}`} cx={b.x} cy={b.y} r={10} style={{ '--i': i } as CSSProperties} />)}
    </svg>
  );
}

/** A neon sign in the corner of the room. */
function Sign({ kind }: { kind: 'flake' | 'tree' }) {
  return (
    <svg className={`jb-sign ${kind}`} viewBox="0 0 100 100" aria-hidden>
      {kind === 'flake'
        ? <g>{[0, 60, 120].map((a) => <g key={a} transform={`rotate(${a} 50 50)`}><path d="M50 8V92M50 22l-10-9M50 22l10-9M50 78l-10 9M50 78l10 9M50 38l-8-7M50 38l8-7M50 62l-8 7M50 62l8 7" /></g>)}</g>
        : <g><path d="M50 10L32 36h10L24 60h12L16 84h68L64 60h12L58 36h10Z" /><path className="trunk" d="M44 84v10h12V84" /><path className="star" d="M50 2l2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9-4.3-4.1 5.9-.8Z" /></g>}
    </svg>
  );
}

function Star() {
  return <svg className="jb-star" viewBox="0 0 100 100" aria-hidden><path d="M50 4l11 30 32 1-25 20 9 31-27-18-27 18 9-31L7 35l32-1Z" /></svg>;
}

/** Level lights either side of the mode plate. */
function Lights({ flip }: { flip?: boolean }) {
  return <div className={`jb-eq ${flip ? 'flip' : ''}`} aria-hidden>{Array.from({ length: 9 }, (_, i) => <i key={i} style={{ '--i': i } as CSSProperties} />)}</div>;
}

/** A bubble tube up the side of the cabinet. */
function Tube({ side }: { side: 'l' | 'r' }) {
  return (
    <div className={`jb-tube ${side}`} aria-hidden>
      {Array.from({ length: 16 }, (_, i) => <i key={i} style={{ '--i': i, '--x': `${10 + ((i * 37) % 70)}%`, '--d': `${4 + ((i * 13) % 5)}s` } as CSSProperties} />)}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Jukebox />);
