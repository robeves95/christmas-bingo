import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MutableRefObject } from 'react';
import type { CallView, PrizeKind, PublicRound, PublicState, RoundType } from '../../../shared/types.ts';
import { PRIZE_LABEL } from '../../../shared/types.ts';
import { Ball, Logo } from '../shared/Logo.tsx';
import { useLiveState, useServerNow } from '../shared/live.ts';
import { money } from '../shared/money.ts';
import { playBuzzer, playFanfare, playPop, playRave, unlockSound } from '../shared/sound.ts';
import { Confetti } from './Confetti.tsx';
import { Snow } from './Snow.tsx';

const W = 1920;
const H = 1080;
type Offset = MutableRefObject<number>;

function useStageScale() {
  const [s, setS] = useState(1);
  useLayoutEffect(() => {
    const fit = () => setS(Math.min(window.innerWidth / W, window.innerHeight / H));
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);
  return s;
}

const params = new URLSearchParams(location.search);

export function Display() {
  const { state, online, offset } = useLiveState();
  const scale = useStageScale();
  const [started, setStarted] = useState(params.has('autostart'));

  useEffect(() => { document.title = state ? `${state.night.title} · TV` : 'Bongo Bingo · TV'; }, [state?.night.title]);

  const start = () => {
    unlockSound();
    setStarted(true);
    document.documentElement.requestFullscreen?.().catch(() => undefined);
  };
  const party = state?.phase === 'bingo' || !!state?.moment;

  return (
    <div className={`tv ${started ? 'tv-live' : ''}`} onClick={started ? undefined : start} onKeyDown={started ? undefined : start} tabIndex={0}>
      <div className={`stage phase-${state?.phase ?? 'lobby'} ${party ? 'party' : ''}`} style={{ '--s': scale } as CSSProperties}>
        <div className="burst" aria-hidden />
        <Snow />
        {state ? <Screen state={state} offset={offset} /> : <div className="loading"><Logo className="logo-xl" /></div>}
        {state?.phase === 'bingo' && <Confetti />}
        {state && <Overlays state={state} started={started} offset={offset} />}
        {!started && (
          <div className="splash">
            <Logo className="splash-logo" />
            <p>Click or press OK to start the display</p>
          </div>
        )}
        {state && <CallAudio state={state} started={started} offset={offset} />}
        {state && <HostVoice state={state} started={started} offset={offset} />}
        {!online && <div className="offline" title="Reconnecting" />}
      </div>
    </div>
  );
}

/** Plays each call: 20 seconds of the song in a music round, the number (host clip or the TV's own voice) otherwise. */
function CallAudio({ state, started, offset }: { state: PublicState; started: boolean; offset: Offset }) {
  const el = useRef<HTMLAudioElement | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const round = state.round;
  const call = state.phase === 'playing' ? round?.call ?? null : null;
  const key = call && round ? `${round.id}:${call.seq}` : '';

  useEffect(() => {
    const stop = () => {
      timers.current.forEach(clearTimeout);
      timers.current = [];
      const a = el.current;
      if (a) { a.onloadedmetadata = null; a.pause(); }
      window.speechSynthesis?.cancel();
    };
    stop();
    if (!started || !call || !round) return stop;
    const age = (Date.now() + offset.current - call.at) / 1000;
    if (round.type !== 'music') {
      if (age > 4) return stop; // an old call (the page was reloaded): say nothing
      playPop();
      if (call.audioUrl) {
        const a = (el.current ??= new Audio());
        a.src = call.audioUrl; a.volume = 1;
        a.play().catch(() => undefined);
      } else if (state.night.speakCalls && window.speechSynthesis) {
        const u = new SpeechSynthesisUtterance(`${call.nickname ? `${call.nickname}. ` : ''}${call.n}`);
        u.lang = 'en-GB'; u.rate = 1.05;
        window.speechSynthesis.speak(u);
      }
      return stop;
    }
    if (!call.audioUrl || age >= call.clipSec - 1) return stop;
    const a = (el.current ??= new Audio());
    const left = call.clipSec - Math.max(0, age);
    a.onloadedmetadata = () => {
      // A full-length track starts at its well-known part; a ready-cut clip plays from the top.
      const from = a.duration > call.start + call.clipSec + 3 ? call.start : 0;
      a.currentTime = from + Math.max(0, age);
      a.volume = 1;
      a.play().catch(() => undefined);
    };
    a.src = call.audioUrl;
    a.load();
    // Fade out over the last second and a half.
    for (let i = 0; i <= 10; i++) {
      timers.current.push(setTimeout(() => { a.volume = Math.max(0, 1 - i / 10); if (i === 10) a.pause(); }, (left - 1.5 + i * 0.15) * 1000));
    }
    return stop;
  }, [key, started]);
  return null;
}

/** Virtual Host: plays each new announcement cue once, in order. A clip with an avatar video shows the
 *  host on screen (the video carries the sound); he slides in, speaks, and slides away when done. */
function HostVoice({ state, started, offset }: { state: PublicState; started: boolean; offset: Offset }) {
  const audio = useRef<HTMLAudioElement | null>(null);
  const video = useRef<HTMLVideoElement | null>(null);
  const lastId = useRef<number | null>(null);
  const run = useRef(0); // bumps on every stop so stale callbacks do nothing
  const [speaking, setSpeaking] = useState(false);
  const [onScreen, setOnScreen] = useState(false);
  const [cutout, setCutout] = useState(false); // transparent (WebM) video: the host stands on the screen itself
  const cue = state.host?.enabled ? state.host.cue : null;

  const stop = () => {
    run.current++;
    const a = audio.current;
    if (a) { a.onended = null; a.onerror = null; a.pause(); a.removeAttribute('src'); a.load(); }
    const v = video.current;
    if (v) { v.onended = null; v.onerror = null; v.pause(); }
    setSpeaking(false);
    setOnScreen(false);
  };

  useEffect(() => {
    if (!cue || cue.id === lastId.current) return;
    lastId.current = cue.id;
    stop();
    // Only play fresh cues: reloading the TV page must not repeat an old announcement.
    const age = Date.now() + offset.current - cue.at;
    if (!started || !cue.urls.length || age > 30_000) return;
    audio.current ??= new Audio();
    const a = audio.current;
    const me = run.current;
    let i = 0;
    const next = () => {
      if (me !== run.current) return;
      if (i >= cue.urls.length) { setSpeaking(false); setOnScreen(false); return; }
      const src = cue.urls[i];
      const vid = cue.videos?.[i] ?? null;
      i++;
      const v = video.current;
      if (vid && v) {
        const fallback = () => { // the video would not play: say it with the voice instead
          if (me !== run.current) return;
          v.onended = null; v.onerror = null;
          playAudio(src);
        };
        v.onended = next;
        v.onerror = fallback;
        v.src = vid;
        v.currentTime = 0;
        setCutout(/\.webm$/i.test(new URL(vid, location.href).pathname));
        setSpeaking(false);
        setOnScreen(true);
        v.play().catch(fallback);
      } else {
        setOnScreen(false);
        playAudio(src);
      }
    };
    const playAudio = (src: string) => {
      a.onended = next;
      a.onerror = next;
      a.src = src;
      a.play().then(() => { if (me === run.current) setSpeaking(true); }).catch(next);
    };
    next();
  }, [cue?.id, started]);

  useEffect(() => { if (!state.host?.enabled) stop(); }, [state.host?.enabled]);
  useEffect(() => () => stop(), []);

  return (
    <>
      <div className={`host-avatar ${cutout ? 'cutout' : ''} ${onScreen ? 'in' : ''}`} aria-hidden>
        <video ref={video} playsInline preload="auto" />
        <div className="host-avatar-tag">Your caller</div>
      </div>
      {speaking && !onScreen && <div className="host-speaking" aria-hidden><i /><i /><i /><i /></div>}
    </>
  );
}

/** Bongo moments and false calls sit over whatever is on screen. */
function Overlays({ state, started, offset }: { state: PublicState; started: boolean; offset: Offset }) {
  const now = useServerNow(offset, 200);
  const moment = state.moment && now < state.moment.until ? state.moment : null;
  const flash = state.flash && now - state.flash.at < 8000 ? state.flash : null;

  useEffect(() => {
    if (!moment || !started) return;
    return playRave(Math.max(1, (moment.until - (Date.now() + offset.current)) / 1000));
  }, [moment?.id, started]);
  useEffect(() => { if (flash && started) playBuzzer(); }, [flash?.id, started]);
  useEffect(() => { if (state.phase === 'bingo' && started) playFanfare(); }, [state.phase === 'bingo' ? state.round?.claim?.kind : null, started]);

  return (
    <>
      {moment && (
        <div className="moment" key={moment.id}>
          <div className="moment-tag">Bongo moment</div>
          <div className="moment-emoji">{moment.emoji}</div>
          <h1>{moment.title}</h1>
          <p>{moment.text}</p>
          <div className="moment-bar"><i style={{ animationDuration: `${Math.max(1, (moment.until - now) / 1000)}s` }} /></div>
        </div>
      )}
      {flash && (
        <div className="false-call" key={flash.id}>
          <div className="false-siren">🚨</div>
          <div>
            <span>False alarm!</span>
            <h2>{flash.name} hasn't got it</h2>
            <p>Forfeit: {flash.forfeit.toLowerCase()}</p>
          </div>
          <div className="false-siren">🚨</div>
        </div>
      )}
    </>
  );
}

function Screen({ state, offset }: { state: PublicState; offset: Offset }) {
  const { phase, round } = state;
  return (
    <>
      {phase === 'lobby' && <Lobby state={state} />}
      {round && phase === 'intro' && <Intro state={state} round={round} />}
      {round && phase === 'playing' && <Playing state={state} round={round} offset={offset} />}
      {round && phase === 'bingo' && <Bingo round={round} />}
      {round && phase === 'roundEnd' && <RoundEnd state={state} round={round} />}
      {phase === 'finale' && <Finale state={state} />}
      <Ticker state={state} />
    </>
  );
}

const TYPE_LABEL: Record<RoundType, string> = { music: 'Music bingo', classic: 'Classic bingo', speed: 'Speed bingo' };
const HOW: Record<RoundType, string[]> = {
  music: ['Your card is 15 songs', 'Hear it, know it, dab it', 'Three across is a line'],
  classic: ['Numbers 1 to 90', 'Dab your numbers as they are called', 'Shout back when the screen says so'],
  speed: ['Nine numbers, 1 to 30', 'Full house only', 'It goes fast. Keep up!'],
};

// ---------------------------------------------------------------------------------------------
function Lobby({ state }: { state: PublicState }) {
  const { players } = state;
  return (
    <div className="lobby">
      <div className="lobby-left">
        <Logo className="logo-xl" />
        {state.night.title.trim().toLowerCase() !== 'bongo bingo' && <h1 className="lobby-title">{state.night.title}</h1>}
        <div className="steps">
          <div className="step"><b>1</b><span>Buy a ticket at the front{state.night.ticketPrice ? ` · ${money(state.night.ticketPrice)}` : ''}</span></div>
          <div className="step"><b>2</b><span>Scan it with your phone camera</span></div>
          <div className="step"><b>3</b><span>Type your name. You're in!</span></div>
        </div>
      </div>
      <div className="roster">
        <div className="roster-head">
          <span>In the room</span>
          <strong className="mono">{players.joined}<small> of {players.sold}</small></strong>
        </div>
        <div className={`roster-names ${players.names.length > 24 ? 'tight' : ''}`}>
          {players.names.length === 0 && <div className="roster-empty">Who's first?</div>}
          {players.names.map((n, i) => <span key={`${n}${i}`} className={`name-chip c${i % 5}`} style={{ '--r': `${((i * 37) % 7) - 3}deg` } as CSSProperties}>{n}</span>)}
        </div>
        {state.pot.prizes > 0 && <div className="roster-pot"><span>Prize pot</span><strong className="mono">{money(state.pot.prizes)}</strong></div>}
      </div>
    </div>
  );
}

function RoundBadge({ round, total }: { round: PublicRound; total: number }) {
  return (
    <div className="round-badge">
      <span className="round-badge-label">Round</span>
      <span className="round-badge-num">{round.order}</span>
      <span className="round-badge-of">of {total}</span>
    </div>
  );
}

function PrizeList({ round, current }: { round: PublicRound; current?: PrizeKind | null }) {
  return (
    <div className="prizes">
      {round.prizes.map((p, i) => (
        <div key={p.kind} className={`prize ${p.winners.length ? 'won' : ''} ${current === p.kind ? 'now' : ''}`} style={{ '--i': i } as CSSProperties}>
          <span className="prize-kind">{PRIZE_LABEL[p.kind]}</span>
          <span className="prize-amount mono">{p.amount > 0 ? money(p.amount) : p.bonus ? '🎁' : '-'}</span>
          {p.winners.length > 0
            ? <span className="prize-note">Won by {p.winners.join(' & ')}</span>
            : p.bonus && <span className="prize-note">+ {p.bonus}</span>}
        </div>
      ))}
    </div>
  );
}

function Intro({ state, round }: { state: PublicState; round: PublicRound }) {
  return (
    <div className="intro">
      <header className="head">
        <RoundBadge round={round} total={state.rounds.length} />
        <div className="head-title">
          <div className="status-tag">{TYPE_LABEL[round.type]}{round.listName ? ` · ${round.listName}` : ''}</div>
          <h1>{round.name}</h1>
        </div>
      </header>
      <div className="intro-body">
        <div className="how">
          <div className="how-head">How it works</div>
          {HOW[round.type].map((h, i) => <div className="how-row" key={h} style={{ '--i': i } as CSSProperties}><b>{i + 1}</b><span>{h}</span></div>)}
          <div className="how-foot">Your card is on your phone now</div>
        </div>
        <div className="intro-prizes">
          <div className="how-head alt">You're playing for</div>
          <PrizeList round={round} />
        </div>
      </div>
    </div>
  );
}

function Playing({ state, round, offset }: { state: PublicState; round: PublicRound; offset: Offset }) {
  const now = useServerNow(offset, 100);
  const call = round.call;
  const prize = round.prizes.find((p) => p.kind === round.stage);
  return (
    <div className={`playing playing-${round.type}`}>
      <header className="head head-small">
        <RoundBadge round={round} total={state.rounds.length} />
        <div className="head-title">
          <div className="status-tag tag-live"><i className="pulse" />{TYPE_LABEL[round.type]} · {round.type === 'music' ? 'song' : 'call'} {round.drawn} of {round.total}</div>
          <h1>{round.name}</h1>
        </div>
        {prize && round.stage && (
          <div className="playing-for">
            <span>Playing for</span>
            <strong>{PRIZE_LABEL[round.stage]}</strong>
            <em className="mono">{prize.amount > 0 ? money(prize.amount) : ''}{prize.bonus ? `${prize.amount > 0 ? ' + ' : ''}${prize.bonus}` : ''}</em>
          </div>
        )}
      </header>
      <div className="play-body">
        {round.type === 'music' ? <NowPlaying call={call} now={now} /> : <NumberCall call={call} />}
        {round.type === 'music' ? <SongList round={round} /> : <NumberBoard round={round} />}
      </div>
      {(round.close.one > 0 || round.close.two > 0) && (
        <div className="sweat" key={`${round.close.one}-${round.close.two}`}>
          {round.close.one > 0
            ? <>🔥 <b>{round.close.one}</b> {round.close.one === 1 ? 'player needs' : 'players need'} just <b>one</b> more</>
            : <>👀 <b>{round.close.two}</b> {round.close.two === 1 ? 'player needs' : 'players need'} two more</>}
        </div>
      )}
    </div>
  );
}

function NowPlaying({ call, now }: { call: CallView | null; now: number }) {
  if (!call) return <div className="now now-wait"><div className="now-big">Eyes down…</div><div className="now-sub">First song coming up</div></div>;
  const elapsed = (now - call.at) / 1000;
  const playing = !call.title;
  return (
    <div className={`now ${playing ? 'now-on' : 'now-reveal'}`} key={call.seq}>
      <div className="now-num">Song {call.seq}</div>
      {playing ? (
        <>
          <div className="eq" aria-hidden>{Array.from({ length: 14 }, (_, i) => <i key={i} style={{ animationDelay: `${(i * 137) % 600}ms` }} />)}</div>
          <div className="now-big">Name that tune!</div>
          <div className="now-bar"><i style={{ width: `${Math.min(100, (elapsed / call.clipSec) * 100)}%` }} /></div>
        </>
      ) : (
        <>
          <div className="now-was">That was</div>
          <div className="now-title">{call.title}</div>
          <div className="now-artist">{call.artist}</div>
        </>
      )}
    </div>
  );
}

function SongList({ round }: { round: PublicRound }) {
  const named = round.called.filter((c) => c.title).reverse();
  return (
    <div className="songs">
      <div className="songs-head">Played so far</div>
      {named.length === 0 && <div className="songs-empty">Nothing yet</div>}
      {named.slice(0, 9).map((c, i) => (
        <div className="songs-row" key={c.seq} style={{ opacity: 1 - i * 0.07 }}>
          <b className="mono">{c.seq}</b>
          <span><strong>{c.title}</strong><em>{c.artist}</em></span>
        </div>
      ))}
      {named.length > 9 && <div className="songs-more">+ {named.length - 9} more on your phone</div>}
    </div>
  );
}

function NumberCall({ call }: { call: CallView | null }) {
  if (!call) return <div className="now now-wait"><div className="now-big">Eyes down…</div><div className="now-sub">First number coming up</div></div>;
  return (
    <div className="now now-number" key={call.seq}>
      <Ball n={call.n} size={430} className="big-ball" />
      <div className="nick">{call.nickname}</div>
      {call.shout && <div className="shout"><span>Everybody shout</span>{call.shout}</div>}
    </div>
  );
}

function NumberBoard({ round }: { round: PublicRound }) {
  const called = new Set(round.called.map((c) => c.n));
  const latest = round.call?.n;
  const last = round.called.slice(-6, -1).reverse();
  return (
    <div className={`board board-${round.total}`}>
      <div className="board-last">
        <span>Last calls</span>
        {last.map((c) => <Ball key={c.seq} n={c.n} size={62} />)}
      </div>
      <div className="board-grid">
        {Array.from({ length: round.total }, (_, i) => i + 1).map((n) => (
          <span key={n} className={`board-n ${called.has(n) ? 'on' : ''} ${n === latest ? 'latest' : ''}`}>{n}</span>
        ))}
      </div>
    </div>
  );
}

function Bingo({ round }: { round: PublicRound }) {
  const claim = round.claim;
  if (!claim) return null;
  const many = claim.winners.length > 1;
  return (
    <div className="bingo">
      <div className="bingo-word">{'BINGO!'.split('').map((ch, i) => <span key={i} style={{ '--i': i } as CSSProperties}>{ch}</span>)}</div>
      <div className="bingo-kind">{PRIZE_LABEL[claim.kind]}</div>
      <div className={`bingo-names ${claim.winners.length > 2 ? 'small' : ''}`}>
        {claim.winners.map((w, i) => <span key={w.ticketNo} style={{ '--i': i } as CSSProperties}>{w.name}</span>)}
      </div>
      {many
        ? <div className="dance-off"><b>Dance-off!</b><span>{claim.winners.length} winners. Best moves takes the lot, or split it {money(claim.amountEach)} each.</span></div>
        : <div className="bingo-prize">{claim.amount > 0 && <strong className="mono">{money(claim.amount)}</strong>}{claim.bonus && <span>{claim.amount > 0 ? '+ ' : ''}{claim.bonus}</span>}</div>}
    </div>
  );
}

function RoundEnd({ state, round }: { state: PublicState; round: PublicRound }) {
  const next = state.rounds.find((r) => r.status === 'pending');
  return (
    <div className="intro round-end">
      <header className="head">
        <RoundBadge round={round} total={state.rounds.length} />
        <div className="head-title">
          <div className="status-tag tag-done">Round complete</div>
          <h1>{round.name}</h1>
        </div>
      </header>
      <div className="intro-body">
        <div className="intro-prizes"><div className="how-head alt">Winners</div><PrizeList round={round} /></div>
        <div className="how next-up">
          <div className="how-head">{next ? 'Next up' : 'That was the last round'}</div>
          {next
            ? <><div className="next-name">{next.name}</div><div className="how-foot">{TYPE_LABEL[next.type]} · a fresh card for everyone</div></>
            : <div className="next-name">Winners to the front!</div>}
        </div>
      </div>
    </div>
  );
}

function Finale({ state }: { state: PublicState }) {
  const wins = state.rounds.flatMap((r) => r.prizes.filter((p) => p.winners.length).map((p) => ({ r, p })));
  return (
    <div className="finale">
      <div className="finale-head">
        <Logo className="logo-md" />
        <h1>Merry Christmas!</h1>
      </div>
      <div className="finale-wins">
        {wins.map(({ r, p }, i) => (
          <div className="finale-win" key={`${r.id}${p.kind}`} style={{ '--i': i } as CSSProperties}>
            <span className="finale-round mono">R{r.order} · {PRIZE_LABEL[p.kind]}</span>
            <strong>{p.winners.join(' & ')}</strong>
            {p.amountEach ? <em className="mono">{money(p.amountEach)}</em> : null}
          </div>
        ))}
      </div>
      <div className="finale-foot">
        <span>{state.players.sold} players</span>
        <span>{money(state.pot.prizes)} in prizes</span>
        {state.pot.charity > 0 && <span>{money(state.pot.charity)} for charity</span>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
function Ticker({ state }: { state: PublicState }) {
  const items: string[] = [];
  const r = state.round;
  switch (state.phase) {
    case 'lobby': items.push('Tickets at the front', 'One ticket plays every round', 'Scan it, type your name, keep your phone handy'); break;
    case 'intro': items.push('Your card is on your phone', 'Lost the page? Scan your ticket again'); break;
    case 'playing': items.push('Dab it on your phone', 'Hit the bingo button and shout it too', 'False calls earn a forfeit'); break;
    case 'bingo': items.push('We have a winner', 'Hold on to your cards'); break;
    case 'roundEnd': items.push('Winners collect at the front', 'New cards coming up'); break;
    case 'finale': items.push('Thanks for playing', 'Winners collect at the front'); break;
  }
  if (r && state.phase !== 'finale') items.push(`Round ${r.order}: ${r.name}`);
  if (state.night.charityPct > 0) items.push(`${state.night.charityPct}% of the pot goes to charity`);
  items.push('Merry Christmas');
  const line = items.join('  ★  ') + '  ★  ';
  return (
    <div className="ticker" aria-hidden>
      <div className="ticker-track"><span>{line.repeat(4)}</span><span>{line.repeat(4)}</span></div>
    </div>
  );
}
