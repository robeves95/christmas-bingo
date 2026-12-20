import { useEffect, useState } from 'react';
import { BOOBY_PRIZES } from '../../../shared/fun.ts';
import { PRIZE_LABEL, PRIZE_ORDER, type Overview, type Prize, type PrizeKind, type RoundType } from '../../../shared/types.ts';
import { api } from '../shared/api.ts';
import { money } from '../shared/money.ts';
import { toast } from './toast.tsx';

interface Draft { id: string; name: string; type: RoundType; list: string; pace: number; prizes: Prize[] }
const TYPE: Record<RoundType, { name: string; about: string }> = {
  music: { name: 'Music bingo', about: '15 songs on a card. A clip of each song plays; dab it when you know it.' },
  classic: { name: 'Classic 90-ball', about: 'A proper bingo ticket: 15 numbers, called with all the nicknames.' },
  speed: { name: 'Speed round', about: '9 numbers from 1–30, called fast. Full house only.' },
};
const kindsFor = (t: RoundType): PrizeKind[] => (t === 'speed' ? ['house'] : PRIZE_ORDER);
const fromOv = (ov: Overview): Draft[] => ov.rounds.map((r) => ({ id: r.id, name: r.name, type: r.type, list: r.list, pace: r.pace, prizes: r.prizes.map((p) => ({ ...p })) }));

export function Rounds({ ov, refresh }: { ov: Overview; refresh: () => Promise<void> }) {
  const [rounds, setRounds] = useState<Draft[]>(() => fromOv(ov));
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const locked = ov.phase !== 'lobby';
  const serverKey = JSON.stringify(fromOv(ov));
  useEffect(() => { if (!dirty) setRounds(fromOv(ov)); }, [serverKey]);

  const edit = (i: number, patch: Partial<Draft>) => { setRounds((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r))); setDirty(true); };
  const setType = (i: number, type: RoundType) => {
    const r = rounds[i];
    const prizes = kindsFor(type).filter((k) => type === 'speed' || k !== 'twoLines' || type === 'classic')
      .map((k) => r.prizes.find((p) => p.kind === k) ?? { kind: k, share: k === 'house' ? 15 : 5, bonus: '' });
    edit(i, { type, prizes, list: type === 'music' ? r.list || ov.playlists[0].key : '', pace: type === 'classic' ? 8 : 5 });
  };
  const togglePrize = (i: number, kind: PrizeKind) => {
    const r = rounds[i];
    const has = r.prizes.some((p) => p.kind === kind);
    const next = has ? r.prizes.filter((p) => p.kind !== kind) : [...r.prizes, { kind, share: 5, bonus: '' }];
    edit(i, { prizes: PRIZE_ORDER.flatMap((k) => next.filter((p) => p.kind === k)) });
  };
  const editPrize = (i: number, kind: PrizeKind, patch: Partial<Prize>) =>
    edit(i, { prizes: rounds[i].prizes.map((p) => (p.kind === kind ? { ...p, ...patch } : p)) });
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= rounds.length) return;
    const next = [...rounds];
    [next[i], next[j]] = [next[j], next[i]];
    setRounds(next); setDirty(true);
  };
  const add = () => {
    setRounds((rs) => [...rs, { id: `new-${Date.now()}`, name: `Round ${rs.length + 1}`, type: 'classic', list: '', pace: 8,
      prizes: [{ kind: 'line', share: 5, bonus: '' }, { kind: 'house', share: 15, bonus: '' }] }]);
    setDirty(true);
  };
  const save = async () => {
    setBusy(true);
    try { await api('PUT', '/admin/rounds', { rounds }); setDirty(false); toast('Rounds saved', 'ok'); await refresh(); }
    catch (e) { toast((e as Error).message); }
    finally { setBusy(false); }
  };

  // What each prize is worth with the tickets sold so far (same sum as the server).
  const pot = ov.state.pot.prizes;
  const total = rounds.reduce((a, r) => a + r.prizes.reduce((b, p) => b + (Number(p.share) || 0), 0), 0);
  const worth = (share: number) => (total ? Math.floor((pot * share) / total / ov.config.roundTo) * ov.config.roundTo : 0);

  return (
    <div className="rounds">
      <section className="panel">
        <div className="presets-head">
          <div>
            <h2>Rounds</h2>
            <p className="help">One ticket plays every round. The prize pot ({money(pot)} so far) is shared out by the "share" of each prize: a share of 10 is worth twice a share of 5.
              {locked ? ' The night has started, so the rounds are locked.' : ''}</p>
          </div>
          <button className="btn btn-hot" disabled={!dirty || busy || locked} onClick={save}>{dirty ? 'Save rounds' : 'Saved ✓'}</button>
        </div>
      </section>

      {rounds.map((r, i) => (
        <section key={r.id} className={`panel round-card type-${r.type}`}>
          <div className="round-head">
            <span className="editor-num">{i + 1}</span>
            <label className="field grow"><span>Name</span>
              <input value={r.name} maxLength={40} disabled={locked} onChange={(e) => edit(i, { name: e.target.value })} /></label>
            <label className="field"><span>Game</span>
              <select value={r.type} disabled={locked} onChange={(e) => setType(i, e.target.value as RoundType)}>
                {(Object.keys(TYPE) as RoundType[]).map((t) => <option key={t} value={t}>{TYPE[t].name}</option>)}
              </select></label>
            {r.type === 'music' && (
              <label className="field"><span>Playlist</span>
                <select value={r.list} disabled={locked} onChange={(e) => edit(i, { list: e.target.value })}>
                  {ov.playlists.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
                </select></label>
            )}
            <label className="field narrow"><span>{r.type === 'music' ? 'Gap (secs)' : 'Pace (secs)'}</span>
              <input type="number" min={2} max={60} value={r.pace} disabled={locked} onChange={(e) => edit(i, { pace: Number(e.target.value) })} /></label>
            {!locked && (
              <div className="round-move">
                <button className="icon" title="Earlier" disabled={i === 0} onClick={() => move(i, -1)}>▲</button>
                <button className="icon" title="Later" disabled={i === rounds.length - 1} onClick={() => move(i, 1)}>▼</button>
                <button className="icon" title="Remove this round" disabled={rounds.length === 1}
                  onClick={() => { if (confirm(`Remove "${r.name}"?`)) { setRounds(rounds.filter((_, j) => j !== i)); setDirty(true); } }}>✕</button>
              </div>
            )}
          </div>
          <p className="help">{TYPE[r.type].about} {r.type === 'music'
            ? `Each clip plays for ${ov.config.clipSec} seconds, then the title shows for ${r.pace} seconds before the next.`
            : `A new number every ${r.pace} seconds when calling by itself.`}</p>
          <table className="ledger prize-table"><thead><tr><th>Prize</th><th>Share</th><th>Worth now</th><th>Silly bonus prize (optional)</th></tr></thead><tbody>
            {kindsFor(r.type).map((k) => {
              const p = r.prizes.find((x) => x.kind === k);
              return (
                <tr key={k} className={p ? '' : 'pending'}>
                  <td><label className="check" style={{ margin: 0 }}>
                    <input type="checkbox" checked={!!p} disabled={locked || k === 'house'} onChange={() => togglePrize(i, k)} /> {PRIZE_LABEL[k]}</label></td>
                  <td>{p && <input className="cell-input num" type="number" min={1} max={1000} value={p.share} disabled={locked}
                    onChange={(e) => editPrize(i, k, { share: Number(e.target.value) })} />}</td>
                  <td className="num">{p ? money(worth(Number(p.share) || 0)) : ''}</td>
                  <td>{p && (
                    <span className="row" style={{ flexWrap: 'nowrap' }}>
                      <input className="cell-input grow" value={p.bonus} maxLength={60} disabled={locked} placeholder="e.g. a tin of Quality Street"
                        onChange={(e) => editPrize(i, k, { bonus: e.target.value })} />
                      {!locked && <button className="icon" title="Suggest one"
                        onClick={() => editPrize(i, k, { bonus: BOOBY_PRIZES[Math.floor(Math.random() * BOOBY_PRIZES.length)] })}>🎲</button>}
                    </span>
                  )}</td>
                </tr>
              );
            })}
          </tbody></table>
        </section>
      ))}

      {!locked && (
        <div className="row">
          <button className="btn" disabled={rounds.length >= 8} onClick={add}>+ Add a round</button>
          <button className="btn btn-hot" disabled={!dirty || busy} onClick={save}>{dirty ? 'Save rounds' : 'Saved ✓'}</button>
        </div>
      )}
    </div>
  );
}
