import { useCallback, useEffect, useRef, useState } from 'react';
import type { Overview, Ticket } from '../../../shared/types.ts';
import { ApiError, api } from '../shared/api.ts';
import { money } from '../shared/money.ts';
import {
  connect, dotsFor, drawQr, isReady, loadSettings, printTickets, reconnect, saveSettings, SIZES, supports, WIDTHS,
  type PrinterMode, type PrinterSettings, type TicketInfo,
} from './printer.ts';
import { toast } from './toast.tsx';

interface SaleResult { tickets: Ticket[]; price: number; joinBase: string }
/** null: printing now. true: printed (or no printer). false: the printer failed. */
type Printed = boolean | null;

const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
const isTyping = (t: EventTarget | null) => t instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName);

let ctx: AudioContext | null = null;
function beep(ok: boolean) {
  try {
    ctx ??= new AudioContext();
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = ok ? 'sine' : 'sawtooth';
    o.frequency.value = ok ? 880 : 160;
    g.gain.setValueAtTime(0.15, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + (ok ? 0.12 : 0.4));
    o.connect(g).connect(ctx.destination);
    o.start(); o.stop(ctx.currentTime + (ok ? 0.12 : 0.4));
  } catch { /* no sound */ }
}

function Qr({ url, size = 220 }: { url: string; size?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const g = c.getContext('2d')!;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, size, size);
    drawQr(g, url, size / 2, 0, size);
  }, [url, size]);
  return <canvas ref={ref} width={size} height={size} className="qr" />;
}

export function Till({ ov, refresh }: { ov: Overview; refresh: () => Promise<void> }) {
  const [printer, setPrinter] = useState<PrinterSettings>(loadSettings);
  const [printerName, setPrinterName] = useState<string | null>(null);
  const [pending, setPending] = useState(0);
  const [flash, setFlash] = useState<{ text: string; ok: boolean; n: number } | null>(null);
  const [failed, setFailed] = useState<{ count: number; clientId: string } | null>(null);
  const [printed, setPrinted] = useState<Record<string, Printed>>({});
  const [show, setShow] = useState<string | null>(null); // ticket id whose QR is on screen
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const open = ov.phase === 'lobby';
  const live = useRef({ open, printer });
  live.current = { open, printer };

  /** Notes the connected printer and, when its name says which width it needs, switches to that width. */
  const connected = (name: string | null) => {
    setPrinterName(name);
    const dots = name && dotsFor(name);
    if (dots) setPrinter((p) => { if (p.dots !== 576) return p; const s = { ...p, dots }; saveSettings(s); return s; });
  };
  useEffect(() => { reconnect(printer).then(connected); }, [printer.mode]);

  const info = useCallback((t: { no: number; code: string; createdAt: number }, base = ov.joinBase, price = ov.config.ticketPrice): TicketInfo => ({
    ticketNo: t.no, code: t.code, url: `${base}/t/${t.code}`, price, title: ov.config.title, createdAt: t.createdAt,
  }), [ov.joinBase, ov.config.ticketPrice, ov.config.title]);

  const doPrint = useCallback(async (ids: string[], tickets: TicketInfo[]) => {
    const mark = (v: Printed) => setPrinted((p) => ({ ...p, ...Object.fromEntries(ids.map((i) => [i, v])) }));
    const p = live.current.printer;
    if (p.mode === 'off') { mark(true); return; }
    mark(null);
    try { await printTickets(tickets, p); mark(true); }
    catch (e) {
      mark(false);
      setPrinterName(null);
      beep(false);
      toast(`Printer problem: ${(e as Error).message}. The tickets are sold: reconnect and press Reprint.`);
    }
  }, []);

  /** Sells `count` tickets. A network failure is retried with the same id, so it never sells twice. */
  const sell = useCallback((count: number, clientId = newId()) => {
    setPending((n) => n + 1);
    const job = queue.current.then(async () => {
      if (!live.current.open) { beep(false); setFlash((f) => ({ text: 'Ticket sales are closed', ok: false, n: (f?.n ?? 0) + 1 })); return; }
      let res: SaleResult | null = null;
      let error = '';
      let retry = true;
      for (let attempt = 0; attempt < 3 && !res; attempt++) {
        try { res = await api<SaleResult>('POST', '/tickets', { count, clientId }); }
        catch (e) {
          if (e instanceof ApiError && e.status < 500) { error = e.message; retry = false; break; }
          error = e instanceof ApiError ? e.message : 'No connection to the server';
          await new Promise((ok) => setTimeout(ok, 700 * (attempt + 1)));
        }
      }
      if (!res) {
        beep(false);
        setFlash((f) => ({ text: `Not sold: ${error}`, ok: false, n: (f?.n ?? 0) + 1 }));
        if (retry) setFailed({ count, clientId });
        return;
      }
      setFailed((f) => (f?.clientId === clientId ? null : f));
      const { tickets, price, joinBase } = res;
      const nos = tickets.map((t) => t.no);
      beep(true);
      setFlash((f) => ({
        text: `${nos.length > 1 ? `Tickets ${nos[0]}–${nos[nos.length - 1]}` : `Ticket ${nos[0]}`} · take ${money(price * nos.length)}`,
        ok: true, n: (f?.n ?? 0) + 1,
      }));
      setShow(tickets[tickets.length - 1].id);
      void doPrint(tickets.map((t) => t.id), tickets.map((t) => info(t, joinBase, price)));
    }).finally(() => { setPending((n) => n - 1); void refresh(); });
    queue.current = job.catch(() => undefined);
  }, [doPrint, info, refresh]);

  // Keys 1-5 sell that many tickets straight away.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
      const n = Number(e.key);
      if (e.key.length === 1 && Number.isInteger(n) && n >= 1 && n <= 5) { e.preventDefault(); sell(n); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sell]);

  const change = (patch: Partial<PrinterSettings>, forget = false) => {
    const s = { ...printer, ...patch };
    setPrinter(s); saveSettings(s);
    if (forget) setPrinterName(null);
  };
  const pick = async () => {
    try { connected(await connect(printer)); toast('Printer connected', 'ok'); }
    catch (e) { if ((e as Error).name !== 'NotFoundError') toast((e as Error).message); }
  };
  const voidTicket = async (id: string, no: number) => {
    if (!confirm(`Cancel ticket ${no}? Give the ${money(ov.config.ticketPrice)} back and tear up the printout. Its QR code stops working.`)) return;
    try { await api('POST', `/tickets/${id}/void`); toast('Cancelled', 'ok'); await refresh(); }
    catch (e) { toast((e as Error).message); }
  };

  const ready = isReady(printer) && !!printerName;
  const sold = ov.players.filter((p) => !p.voided);
  const recent = [...ov.players].sort((a, b) => b.no - a.no);
  const shown = ov.players.find((p) => p.id === show && !p.voided) ?? null;

  return (
    <div className="till">
      <section className={`panel till-printer ${printer.mode === 'off' ? '' : ready ? 'ok' : 'warn'}`}>
        <strong>Printer</strong>
        <select value={printer.mode} onChange={(e) => change({ mode: e.target.value as PrinterMode }, true)}>
          <option value="off">No printer (show the QR on this screen)</option>
          <option value="usb" disabled={!supports.usb}>USB receipt printer (direct)</option>
          <option value="serial" disabled={!supports.serial}>Bluetooth / serial receipt printer</option>
          <option value="browser">Print dialog (any printer)</option>
        </select>
        <select value={printer.dots} onChange={(e) => change({ dots: Number(e.target.value) })}>
          {WIDTHS.map((w) => <option key={w.dots} value={w.dots}>{w.label}</option>)}
        </select>
        <select value={printer.size} onChange={(e) => change({ size: Number(e.target.value) })}>
          {SIZES.map((z) => <option key={z.size} value={z.size}>{z.label}</option>)}
        </select>
        {printer.mode === 'serial' && (
          <select value={printer.baud} onChange={(e) => change({ baud: Number(e.target.value) }, true)}>
            {[9600, 19200, 38400, 57600, 115200].map((b) => <option key={b} value={b}>{b} baud</option>)}
          </select>
        )}
        {(printer.mode === 'usb' || printer.mode === 'serial') && (
          <button className="btn btn-sm" onClick={pick}>{printerName ? 'Change printer' : 'Connect printer'}</button>
        )}
        {printer.mode !== 'off' && (
          <button className="btn btn-sm btn-ghost" disabled={!ready}
            onClick={() => doPrint(['test'], [info({ no: 0, code: 'TEST00', createdAt: Date.now() })])}>Test print</button>
        )}
        <span className="till-printer-state">
          {printer.mode === 'off' ? 'Tickets will not print' : ready ? `✓ ${printerName}` : 'Not connected'}
        </span>
      </section>

      <section className="panel till-main">
        <div className="till-head">
          <div>
            <div className={`till-status ${open ? 'open' : ''}`}>{open ? '● Ticket sales open' : '● Ticket sales closed'}</div>
            <h2>{money(ov.config.ticketPrice)} a ticket</h2>
            <p className="help" style={{ margin: 0 }}>One ticket plays every round. Each ticket prints with its own QR code: one phone per ticket.
              {open ? ' Press a key or a button; it sells straight away.' : ' Sales closed when the first round started.'}</p>
          </div>
          <dl className="kv till-totals">
            <dt>Sold</dt><dd>{sold.length}</dd>
            <dt>Joined</dt><dd>{sold.filter((p) => p.joined).length}</dd>
            <dt className="strong">Cash in</dt><dd className="strong">{money(sold.length * ov.config.ticketPrice)}</dd>
          </dl>
        </div>

        <div className={`till-grid sell ${open ? '' : 'closed'}`}>
          {[1, 2, 3, 4, 5].map((n) => (
            <button key={n} className="till-runner" disabled={!open} onClick={() => sell(n)}>
              <kbd>{n}</kbd>
              <span className="till-runner-name">{n} ticket{n === 1 ? '' : 's'}</span>
              <span className="till-runner-count">take {money(n * ov.config.ticketPrice)}</span>
            </button>
          ))}
        </div>

        {flash && (
          <div key={flash.n} className={`till-flash ${flash.ok ? 'ok' : 'bad'}`}>
            {flash.ok ? '✓' : '✕'} {flash.text}
            {pending > 0 && <em>{pending} more on the way…</em>}
            {!flash.ok && failed && <button className="btn btn-sm" onClick={() => { const f = failed; setFailed(null); sell(f.count, f.clientId); }}>Try again</button>}
          </div>
        )}

        {shown && (
          <div className="till-qr">
            <Qr url={`${ov.joinBase}/t/${shown.code}`} />
            <div>
              <div className="eyebrow">Ticket {shown.no}{shown.name ? ` · ${shown.name}` : ''}</div>
              <p>No printer, or the print is smudged? They can scan this instead, or go to</p>
              <p><strong>{ov.joinBase.replace(/^https?:\/\//, '')}</strong> and type <strong className="code">{shown.code}</strong></p>
              <button className="btn btn-sm btn-ghost" onClick={() => setShow(null)}>Hide</button>
            </div>
          </div>
        )}
      </section>

      <section className="panel till-sales">
        <h3>Tickets <span className="hint">{recent.length ? 'newest first' : ''}</span></h3>
        {!recent.length ? <div className="empty small">No tickets sold yet.</div> : (
          <table><tbody>
            {recent.map((p) => (
              <tr key={p.id} className={p.voided ? 'voided' : ''}>
                <td className="num strong">#{p.no}</td>
                <td>{p.voided ? 'Cancelled' : p.name ?? <span className="muted">not scanned yet</span>}</td>
                <td className="code">{p.code}</td>
                <td className="muted">{printed[p.id] === null ? 'Printing…' : printed[p.id] === false ? '⚠ not printed' : ''}</td>
                <td className="till-actions">
                  {!p.voided && (
                    <>
                      <button className="btn btn-sm btn-ghost" onClick={() => setShow(p.id)}>Show QR</button>
                      <button className="btn btn-sm btn-ghost" disabled={printer.mode === 'off'}
                        onClick={() => doPrint([p.id], [{ ...info(p), reprint: true }])}>Reprint</button>
                      {open && <button className="btn btn-sm btn-danger-ghost" onClick={() => voidTicket(p.id, p.no)}>Cancel</button>}
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody></table>
        )}
      </section>
    </div>
  );
}
