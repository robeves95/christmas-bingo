import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { JUKE_LABEL, type JukeState, type JukeTrack } from '../../../shared/types.ts';
import '../shared/base.css';
import { useFeed } from '../shared/live.ts';
import './jukebox.css';
import { type YTPlayer, youtube } from './youtube.ts';

const W = 1920;
const H = 1080;
const params = new URLSearchParams(location.search);
const report = (what: 'ended' | 'failed', seq: number) =>
  fetch(`/api/jukebox/${what}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ seq }) }).catch(() => undefined);

/** A1, A2 ... like the buttons on a real one. */
export const code = (i: number) => (i < 0 ? '--' : `${String.fromCharCode(65 + (Math.floor(i / 10) % 26))}${(i % 10) + 1}`);

function Jukebox() {
  const { value: state, online } = useFeed<JukeState>('/api/jukebox/stream', '/api/jukebox/state', 'jukebox', (s) => s.serverTime);
  const [started, setStarted] = useState(params.has('autostart'));
  const [scale, setScale] = useState(1);
  const [progress, setProgress] = useState({ at: 0, of: 0 });
  const holder = useRef<HTMLDivElement>(null);
  const player = useRef<YTPlayer | null>(null);
  const ready = useRef(false);
  const live = useRef(state);
  live.current = state;
  const loaded = useRef<number | null>(null);

  useLayoutEffect(() => {
    const fit = () => setScale(Math.min(window.innerWidth / W, window.innerHeight / H));
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);

  const list = state ? state.lists[state.mode] : [];
  const now = list.find((t) => t.id === state?.nowId) ?? null;
  const next = list.find((t) => t.id === state?.nextId) ?? null;

  /** Make the player match the jukebox: the right song, playing or paused, at the right volume. */
  const sync = () => {
    const s = live.current;
    const p = player.current;
    if (!s || !p || !ready.current) return;
    const track = s.lists[s.mode].find((t) => t.id === s.nowId);
    p.setVolume(s.volume[s.mode]);
    if (!track) { if (loaded.current !== null) { p.pauseVideo(); } return; }
    if (loaded.current !== s.seq) {
      if (!s.playing) return; // nothing is loaded until the host presses play
      loaded.current = s.seq;
      p.unMute();
      p.loadVideoById(track.videoId);
      return;
    }
    const st = p.getPlayerState();
    if (s.playing && (st === 2 || st === 5 || st === -1)) p.playVideo();
    if (!s.playing && (st === 1 || st === 3)) p.pauseVideo();
  };

  useEffect(() => {
    if (!started || !holder.current) return;
    let gone = false;
    const el = document.createElement('div');
    holder.current.appendChild(el);
    void youtube().then((YT) => {
      if (gone) return;
      player.current = new YT.Player(el, {
        width: '100%', height: '100%',
        playerVars: { autoplay: 1, controls: 0, rel: 0, modestbranding: 1, iv_load_policy: 3, playsinline: 1, disablekb: 1, fs: 0 },
        events: {
          onReady: () => { ready.current = true; sync(); },
          onStateChange: ({ data }) => { if (data === 0 && loaded.current !== null) void report('ended', loaded.current); },
          onError: () => { if (loaded.current !== null) void report('failed', loaded.current); },
        },
      });
    });
    return () => { gone = true; ready.current = false; player.current?.destroy(); player.current = null; };
  }, [started]);

  useEffect(sync, [state?.seq, state?.playing, state?.mode, state && state.volume[state.mode], state?.nowId]);

  // Progress bar, and a nudge if the player and the jukebox have drifted apart.
  useEffect(() => {
    if (!started) return;
    const t = setInterval(() => {
      const p = player.current;
      if (!p || !ready.current) return;
      try { setProgress({ at: p.getCurrentTime() || 0, of: p.getDuration() || 0 }); } catch { /* not ready */ }
      sync();
    }, 1000);
    return () => clearInterval(t);
  }, [started]);

  const mode = state?.mode ?? 'dinner';
  const playing = !!state?.playing && !!now;
  const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

  return (
    <div className={`jb ${started ? 'jb-live' : ''}`} onClick={started ? undefined : () => setStarted(true)} onKeyDown={started ? undefined : () => setStarted(true)} tabIndex={0}>
      <div className={`jb-stage mode-${mode} ${playing ? 'playing' : ''}`} style={{ '--s': scale } as CSSProperties}>
        <div className="jb-cabinet">
          <div className="jb-arch"><i /><i /><i /></div>
          <header className="jb-marquee">
            <span className="jb-star">✦</span>
            <h1>Christmas Jukebox</h1>
            <span className="jb-mode">{JUKE_LABEL[mode]}</span>
          </header>

          <Tube side="l" />
          <Tube side="r" />

          <div className="jb-screen">
            <div className="jb-video" ref={holder} />
            {(!playing || !started) && (
              <div className="jb-idle">
                <span className="jb-note">♪</span>
                <strong>{!state ? 'Warming up…' : !list.length ? 'No songs yet' : now && !state.playing ? 'Paused' : 'Ready when you are'}</strong>
                <small>{!list.length ? 'Add some in the jukebox controls' : 'Press play in the jukebox controls'}</small>
              </div>
            )}
          </div>
          <div className="jb-bar"><i style={{ width: `${progress.of ? Math.min(100, (progress.at / progress.of) * 100) : 0}%` }} /></div>

          <footer className="jb-deck">
            <Strip label="Now playing" track={now} tag={code(list.findIndex((t) => t.id === now?.id))} big
              extra={playing && progress.of ? `${mmss(progress.at)} / ${mmss(progress.of)}` : ''} />
            <div className="jb-eq" aria-hidden>{Array.from({ length: 12 }, (_, i) => <i key={i} style={{ '--i': i } as CSSProperties} />)}</div>
            <Strip label="Up next" track={next} tag={code(list.findIndex((t) => t.id === next?.id))} />
          </footer>
        </div>
      </div>
      {!started && <div className="jb-start"><span>Click anywhere to switch the jukebox on</span><small>Browsers only allow sound after a click</small></div>}
      {started && !online && <div className="jb-offline">Reconnecting…</div>}
    </div>
  );
}

function Strip({ label, track, tag, big, extra }: { label: string; track: JukeTrack | null; tag: string; big?: boolean; extra?: string }) {
  return (
    <div className={`jb-strip ${big ? 'big' : ''}`}>
      <div className="jb-strip-top"><b>{label}</b><span className="mono">{extra}</span></div>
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

/** A bubble tube up the side of the cabinet. */
function Tube({ side }: { side: 'l' | 'r' }) {
  return (
    <div className={`jb-tube ${side}`} aria-hidden>
      {Array.from({ length: 14 }, (_, i) => <i key={i} style={{ '--i': i, '--x': `${10 + ((i * 37) % 70)}%`, '--d': `${4 + ((i * 13) % 5)}s` } as CSSProperties} />)}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Jukebox />);
