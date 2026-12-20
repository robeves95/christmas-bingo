import { useEffect, useState } from 'react';
import type { Config, Overview } from '../../../shared/types.ts';
import { api } from '../shared/api.ts';
import { toast } from './toast.tsx';

export function Settings({ ov, refresh }: { ov: Overview; refresh: () => Promise<void> }) {
  const c = ov.config;
  const [f, setF] = useState({ title: c.title, price: String(c.ticketPrice / 100), charityPct: String(c.charityPct), roundTo: c.roundTo, clipSec: String(c.clipSec), publicUrl: c.publicUrl });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setF({ title: c.title, price: String(c.ticketPrice / 100), charityPct: String(c.charityPct), roundTo: c.roundTo, clipSec: String(c.clipSec), publicUrl: c.publicUrl });
  }, [c.title, c.ticketPrice, c.charityPct, c.roundTo, c.clipSec, c.publicUrl]);

  const put = async (body: Partial<Config>, ok = 'Saved') => {
    setBusy(true);
    try { await api('PUT', '/admin/config', body); toast(ok, 'ok'); await refresh(); }
    catch (e) { toast((e as Error).message); }
    finally { setBusy(false); }
  };
  const sold = ov.players.length > 0;

  return (
    <div className="settings">
      <section className="panel">
        <h3>The night</h3>
        <form className="form-grid" onSubmit={(e) => {
          e.preventDefault();
          put({ title: f.title, ticketPrice: Math.round(Number(f.price) * 100), charityPct: Number(f.charityPct), roundTo: f.roundTo, clipSec: Number(f.clipSec), publicUrl: f.publicUrl });
        }}>
          <label className="field wide"><span>Name on the TV and the tickets</span>
            <input value={f.title} maxLength={40} onChange={(e) => setF({ ...f, title: e.target.value })} /></label>
          <label className="field"><span>Ticket price (£)</span>
            <input type="number" min={0} max={100} step={0.5} value={f.price} disabled={sold} onChange={(e) => setF({ ...f, price: e.target.value })} />
            <small>{sold ? 'Locked: tickets have been sold.' : 'One ticket plays every round.'}</small></label>
          <label className="field"><span>To charity (%)</span>
            <input type="number" min={0} max={100} value={f.charityPct} onChange={(e) => setF({ ...f, charityPct: e.target.value })} />
            <small>Taken off before the prizes. 0 = it all goes on prizes.</small></label>
          <label className="field"><span>Round prizes down to</span>
            <select value={f.roundTo} onChange={(e) => setF({ ...f, roundTo: Number(e.target.value) })}>
              <option value={1}>1p</option><option value={10}>10p</option><option value={50}>50p</option><option value={100}>£1</option><option value={500}>£5</option>
            </select>
            <small>Anything left over goes on the last full house.</small></label>
          <label className="field"><span>Song clip (seconds)</span>
            <input type="number" min={5} max={60} value={f.clipSec} onChange={(e) => setF({ ...f, clipSec: e.target.value })} />
            <small>How long each song plays in a music round.</small></label>
          <label className="field wide"><span>Address in the ticket QR codes</span>
            <input value={f.publicUrl} placeholder={ov.joinBase} onChange={(e) => setF({ ...f, publicUrl: e.target.value })} />
            <small>Leave empty to use {ov.joinBase}. Phones must be able to reach it.</small></label>
          <div className="wide"><button className="btn btn-hot" disabled={busy}>Save</button></div>
        </form>
      </section>

      <section className="panel">
        <h3>Bongo chaos</h3>
        <label className="check"><input type="checkbox" checked={c.moments} disabled={busy} onChange={(e) => put({ moments: e.target.checked })} />
          Surprise Bongo moments during rounds (dance breaks, the conga, paper hats…). You can always fire one by hand from the Live tab.</label>
        <label className="check"><input type="checkbox" checked={c.speakCalls} disabled={busy} onChange={(e) => put({ speakCalls: e.target.checked })} />
          The TV reads out numbers in its own voice when the Virtual Host has no clip for them.</label>
      </section>

      <section className="panel danger">
        <h3>Start a new night</h3>
        <p>Deletes every ticket, name and result, and puts the night back to the start. Rounds, songs, MP3s and the Virtual Host are kept. Use it after a rehearsal.</p>
        <button className="btn btn-danger" disabled={busy} onClick={async () => {
          const v = prompt('This deletes every ticket and result. Type RESET to go ahead.');
          if (v === null) return;
          setBusy(true);
          try { await api('POST', '/admin/reset', { confirm: v.trim().toUpperCase() }); toast('Ready for a new night', 'ok'); await refresh(); }
          catch (e) { toast((e as Error).message); }
          finally { setBusy(false); }
        }}>Start a new night…</button>
      </section>
    </div>
  );
}
