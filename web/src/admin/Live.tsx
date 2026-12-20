import { useState } from 'react';
import { MOMENTS } from '../../../shared/fun.ts';
import { PRIZE_LABEL, type AdminPlayer, type Overview, type Phase } from '../../../shared/types.ts';
import { api } from '../shared/api.ts';
import { money } from '../shared/money.ts';
import { toast } from './toast.tsx';

const RAIL: [Phase, string][] = [
  ['lobby', 'Tickets'], ['intro', 'Round intro'], ['playing', 'Eyes down'], ['bingo', 'Bingo!'], ['roundEnd', 'Round over'], ['finale', 'Goodnight'],
];

export function Live({ ov, refresh, go }: { ov: Overview; refresh: () => Promise<void>; go: (tab: string) => void }) {
  const [busy, setBusy] = useState(false);
  const s = ov.state;
  const round = s.round;
  const phase = ov.phase;

  const run = async (path: string, body?: object, ok?: string) => {
    setBusy(true);
    try { await api('POST', path, body ?? {}); if (ok) toast(ok, 'ok'); }
    catch (e) { toast((e as Error).message); }
    finally { await refresh(); setBusy(false); }
  };

  // ---- things worth knowing before pressing the big button ----
  const warnings: { text: string; tab?: string }[] = [];
  const live = ov.players.filter((p) => !p.voided);
  const waiting = live.filter((p) => !p.joined);
  if (phase === 'lobby') {
    if (!live.length) warnings.push({ text: 'No tickets sold yet. Sell them in the Till tab.', tab: 'till' });
    for (const r of ov.rounds.filter((x) => x.type === 'music')) {
      const songs = ov.songs.filter((x) => x.list === r.list);
      const missing = songs.filter((x) => !x.ready).length;
      if (missing) warnings.push({ text: `Round ${r.order} "${r.name}": ${missing} of ${songs.length} songs have no MP3 yet. They would play as silence.`, tab: 'songs' });
    }
    if (waiting.length) warnings.push({ text: `${waiting.length} ticket${waiting.length === 1 ? ' has' : 's have'} not been scanned yet: ${waiting.map((p) => `#${p.no}`).join(', ')}. They can still join after you start.` });
  }
  const nextRound = ov.rounds.find((r) => r.status === 'pending');

  let eyebrow = '', title = '', button = '', sub = '';
  switch (phase) {
    case 'lobby':
      eyebrow = 'Before the games'; title = `${s.players.joined} of ${s.players.sold} players in`;
      sub = 'The TV shows who has joined. Starting the first round closes ticket sales for good.';
      button = 'Close sales & start Round 1 ▶'; break;
    case 'intro':
      eyebrow = `Round ${round?.order} of ${ov.rounds.length}`; title = round?.name ?? '';
      sub = 'The TV explains the round. Cards are on the phones. Press when the room is ready.';
      button = 'Eyes down ▶'; break;
    case 'playing':
      eyebrow = `Round ${round?.order}: ${round?.name} · playing for ${round?.stage ? PRIZE_LABEL[round.stage] : ''}`;
      title = ov.nowCalling ?? 'Ready for the first call';
      sub = `${round?.drawn ?? 0} of ${round?.total ?? 0} called. ${s.auto ? 'Calling by itself.' : 'You are calling by hand.'}`;
      button = round?.type === 'music' ? 'Next song ▶' : 'Next number ▶'; break;
    case 'bingo':
      eyebrow = `BINGO! ${round?.claim ? PRIZE_LABEL[round.claim.kind] : ''}`;
      title = round?.claim?.winners.map((w) => w.name).join(' & ') ?? '';
      sub = round?.claim && round.claim.winners.length > 1
        ? `${round.claim.winners.length} winners. Split ${money(round.claim.amount)} between them, or hold a dance-off and pick one.`
        : `Wins ${money(round?.claim?.amount ?? 0)}${round?.claim?.bonus ? ` and ${round.claim.bonus}` : ''}. The card has been checked.`;
      button = round?.claim && round.claim.winners.length > 1 ? `Split it (${money(round.claim.amountEach)} each) ▶` : 'Pay out & carry on ▶'; break;
    case 'roundEnd':
      eyebrow = `Round ${round?.order} finished`; title = nextRound ? `Next: ${nextRound.name}` : 'That was the last round';
      sub = 'The TV shows the winners of the round.';
      button = nextRound ? `Start Round ${nextRound.order} ▶` : 'Goodnight screen ▶'; break;
    case 'finale':
      eyebrow = 'The night is finished'; title = 'Goodnight!';
      sub = 'The TV shows every winner. To play again, use Start a new night in Settings.'; break;
  }

  const confirmStart = () => {
    if (phase !== 'lobby') return true;
    return confirm(`Close ticket sales and start the first round?\n\n${live.length} ticket${live.length === 1 ? '' : 's'} sold. No more can be sold after this.`);
  };
  const claimIds = round?.claim ? round.claim.winners.map((w) => live.find((p) => p.no === w.ticketNo)).filter((p): p is AdminPlayer => !!p) : [];

  return (
    <div className="live">
      <section className="panel">
        <ol className="rail">
          {RAIL.map(([p, label], i) => (
            <li key={p} className={p === phase ? 'on' : RAIL.findIndex(([x]) => x === phase) > i ? 'done' : ''}>{label}</li>
          ))}
        </ol>
        <div className="control-main">
          <div className="control-now">
            <div className="eyebrow">{eyebrow}</div>
            <h2>{title}</h2>
            <p className="help" style={{ margin: '8px 0 0' }}>{sub}</p>
          </div>
          <div className="control-buttons">
            {button && (
              <button className="btn btn-hot btn-xl" disabled={busy || (phase === 'lobby' && !live.length)}
                onClick={() => { if (confirmStart()) run('/control/advance', { expect: phase }); }}>{button}</button>
            )}
            {phase === 'bingo' && claimIds.length > 1 && claimIds.map((p) => (
              <button key={p.id} className="btn btn-lg" disabled={busy} onClick={() => run('/control/resolve', { winnerId: p.id })}>
                🕺 {p.name ?? `Ticket ${p.no}`} wins it all
              </button>
            ))}
          </div>
        </div>

        <div className="control-extra">
          {phase === 'playing' && (
            <button className={`btn ${s.auto ? 'on' : ''}`} disabled={busy} onClick={() => run('/control/auto', { on: !s.auto })}>
              {s.auto ? '⏸ Pause calling' : '▶ Call automatically'}
            </button>
          )}
          {(phase === 'playing' || phase === 'intro' || phase === 'roundEnd') && (
            <select className="moment-pick" value="" disabled={busy} onChange={(e) => {
              if (e.target.value === 'stop') run('/control/moment', { stop: true });
              else if (e.target.value) run('/control/moment', { key: e.target.value });
            }}>
              <option value="">🎉 Bongo moment…</option>
              <option value="random">🎲 Surprise me</option>
              {MOMENTS.map((m) => <option key={m.key} value={m.key}>{m.emoji} {m.title}</option>)}
              {s.moment && <option value="stop">✕ Clear it from the TV</option>}
            </select>
          )}
          {s.host.enabled && phase !== 'playing' && (
            <span className="host-controls">
              <button className="btn btn-ghost" disabled={busy} onClick={() => run('/control/announce', { action: 'replay' })}>🔊 Host: say it again</button>
              <button className="btn btn-ghost" disabled={busy} onClick={() => run('/control/announce', { action: 'stop' })}>Shush</button>
            </span>
          )}
          <span className="grow" />
          <button className="btn btn-ghost" disabled={busy || !ov.canUndo} onClick={() => {
            if (confirm('Go back one step? This undoes the last call, bingo or phase change.')) run('/control/undo', undefined, 'Went back one step');
          }}>↩ Undo</button>
        </div>

        {s.moment && <div className="settle-note">On the TV now: {s.moment.emoji} {s.moment.title} Calling waits until it clears.</div>}
        {round && phase === 'playing' && (round.close.one > 0 || round.close.two > 0) && (
          <div className="sweat">😰 {round.close.one} player{round.close.one === 1 ? '' : 's'} need one more · {round.close.two} need two</div>
        )}
        {warnings.length > 0 && (
          <ul className="warnings">
            {warnings.map((w) => <li key={w.text}>{w.text} {w.tab && <button className="link" onClick={() => go(w.tab!)}>Fix →</button>}</li>)}
          </ul>
        )}
      </section>

      <div className="live-grid">
        <Players ov={ov} busy={busy} run={run} refresh={refresh} />
        <aside className="live-side">
          <section className="panel">
            <h3>The pot</h3>
            <dl className="kv">
              <dt>{s.players.sold} ticket{s.players.sold === 1 ? '' : 's'} × {money(s.night.ticketPrice)}</dt><dd>{money(s.pot.gross)}</dd>
              {s.pot.charity > 0 && <><dt>Charity ({s.night.charityPct}%)</dt><dd>{money(s.pot.charity)}</dd></>}
              <dt className="strong">Prizes</dt><dd className="strong">{money(s.pot.prizes)}</dd>
            </dl>
          </section>
          <section className="panel">
            <h3>Prizes to pay out</h3>
            {s.rounds.map((r) => (
              <div key={r.id} className={`pay-round ${r.status}`}>
                <div className="pay-round-name"><span className="chip">{r.order}</span> {r.name}</div>
                <table className="ledger"><tbody>
                  {r.prizes.map((p) => (
                    <tr key={p.kind} className={p.winners.length ? '' : 'pending'}>
                      <td>{PRIZE_LABEL[p.kind]}{p.bonus && <div className="muted small">+ {p.bonus}</div>}</td>
                      <td>{p.winners.length ? p.winners.join(' & ') : '—'}</td>
                      <td className="num">{p.winners.length > 1 ? `${money(p.amountEach ?? 0)} each` : money(p.amount)}</td>
                    </tr>
                  ))}
                </tbody></table>
              </div>
            ))}
          </section>
        </aside>
      </div>
    </div>
  );
}

function Players({ ov, busy, run, refresh }: {
  ov: Overview; busy: boolean; run: (path: string, body?: object, ok?: string) => Promise<void>; refresh: () => Promise<void>;
}) {
  const playing = ov.phase === 'playing' || ov.phase === 'bingo';
  const list = ov.players.filter((p) => !p.voided);
  const sorted = playing ? [...list].sort((a, b) => (a.toGo ?? 99) - (b.toGo ?? 99) || a.no - b.no) : list;
  const rename = async (p: AdminPlayer) => {
    const name = prompt(`Name for ticket ${p.no}`, p.name ?? '');
    if (name === null) return;
    try { await api('PUT', `/tickets/${p.id}`, { name }); await refresh(); } catch (e) { toast((e as Error).message); }
  };
  return (
    <section className="panel">
      <h3>Players <span className="hint">{list.filter((p) => p.joined).length} of {list.length} joined</span></h3>
      {playing && <p className="help">Closest to winning first. If somebody has won and not noticed, call it for them.</p>}
      {!list.length ? <div className="empty small">No tickets yet.</div> : (
        <div className="table-wrap"><table className="ledger players"><thead>
          <tr><th>#</th><th>Name</th><th>{playing ? 'To go' : 'Code'}</th><th /></tr>
        </thead><tbody>
          {sorted.map((p) => (
            <tr key={p.id} className={playing && p.toGo === 0 ? 'win' : p.joined ? '' : 'pending'}>
              <td className="num">{p.no}</td>
              <td>{p.name ?? <em>not scanned yet</em>}</td>
              <td className="num">{playing ? (p.toGo === null ? '—' : p.toGo === 0 ? 'BINGO' : p.toGo) : p.code}</td>
              <td className="till-actions">
                {ov.phase === 'playing' && p.toGo === 0 && (
                  <button className="btn btn-sm btn-hot" disabled={busy} onClick={() => run('/control/award', { ticketId: p.id })}>Call it for them</button>
                )}
                <button className="btn btn-sm btn-ghost" onClick={() => rename(p)}>Rename</button>
              </td>
            </tr>
          ))}
        </tbody></table></div>
      )}
    </section>
  );
}
