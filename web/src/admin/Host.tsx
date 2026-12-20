import { useEffect, useRef, useState } from 'react';
import type { HostItem, HostView, HostVoice } from '../../../shared/types.ts';
import { api, apiBytes } from '../shared/api.ts';
import { toast } from './toast.tsx';

const STATUS: Record<HostItem['status'], string> = {
  ready: '✓ Audio ready',
  stale: '↻ Script or voice changed',
  missing: '○ No audio yet',
  empty: '○ No script',
};

/** One shared player so only one clip plays at a time in admin. */
const player = new Audio();
let stopVideo = () => {};
function play(url: string) {
  stopVideo();
  player.pause();
  player.src = url;
  player.play().catch((e) => toast(`Couldn't play: ${(e as Error).message}`));
}

export function Host() {
  const [view, setView] = useState<HostView | null>(null);
  const load = async () => {
    try { setView(await api<HostView>('GET', '/admin/host')); } catch (e) { toast((e as Error).message); }
  };
  useEffect(() => { load(); return () => player.pause(); }, []);
  if (!view) return <div className="empty">Loading…</div>;

  const setItem = (it: HostItem) => setView((v) => v && { ...v, items: v.items.map((x) => (x.target === it.target ? it : x)) });
  return (
    <div className="host">
      <Setup view={view} setView={setView} />
      <Scripts view={view} setItem={setItem} />
    </div>
  );
}

function Setup({ view, setView }: { view: HostView; setView: (v: HostView) => void }) {
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [voices, setVoices] = useState<HostVoice[] | null>(null);
  const [all, setAll] = useState(false);

  const put = async (body: object, ok?: string) => {
    setBusy(true);
    try { setView(await api<HostView>('PUT', '/admin/host', body)); if (ok) toast(ok, 'ok'); return true; }
    catch (e) { toast((e as Error).message); return false; }
    finally { setBusy(false); }
  };
  const loadVoices = async (showAll = all) => {
    try { setVoices(await api<HostVoice[]>('GET', `/admin/host/voices${showAll ? '?all=1' : ''}`)); }
    catch (e) { toast((e as Error).message); }
  };
  useEffect(() => { if (view.hasKey) loadVoices(); }, [view.hasKey]);
  // While name clips are being made, keep the count up to date.
  useEffect(() => {
    if (!view.names.busy) return;
    const t = setTimeout(async () => { try { setView(await api<HostView>('GET', '/admin/host')); } catch { /* next time */ } }, 2500);
    return () => clearTimeout(t);
  }, [view]);

  const ready = view.items.filter((i) => i.status === 'ready').length;
  return (
    <section className="panel host-setup">
      <div className="host-title">
        <div>
          <h2>Virtual Host</h2>
          <p className="help">An ElevenLabs voice welcomes the room, introduces each round, calls the numbers and shames false calls, through the TV's speakers.
            It speaks by itself whenever the night moves on. Make the audio before the night.
            Until a voice is set up, the TV's own voice reads the numbers (Settings) and everything else is silent.</p>
        </div>
        <button className={`btn btn-lg host-switch ${view.enabled ? 'on' : ''}`} disabled={busy || (!view.enabled && !ready)}
          title={!ready ? 'Make some audio first' : undefined}
          onClick={() => put({ enabled: !view.enabled }, view.enabled ? 'Host switched off' : 'Host switched on')}>
          {view.enabled ? '● Host is ON' : '○ Host is OFF'}
        </button>
      </div>

      <div className="host-steps">
        <div className="host-step">
          <h3><span className="step-n">1</span> ElevenLabs API key</h3>
          {view.hasKey && <p className="ok-line">✓ Key saved. Paste a new one to replace it.</p>}
          <form className="row" onSubmit={async (e) => { e.preventDefault(); if (await put({ apiKey: key }, 'API key saved')) setKey(''); }}>
            <input type="password" placeholder={view.hasKey ? '••••••••••••' : 'sk_…'} value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" />
            <button className="btn" disabled={busy || !key.trim()}>Save key</button>
          </form>
          <p className="help small">Find it at elevenlabs.io → Developers → API keys. It needs Text to Speech and Voices (read) access. It is stored on the server and never shown again.</p>
        </div>

        <div className="host-step">
          <h3><span className="step-n">2</span> Voice</h3>
          {!view.hasKey ? <p className="help">Save your API key first.</p> : !voices ? <p className="help">Loading your voices…</p> : (
            <>
              <div className="row">
                <select value={view.voiceId ?? ''} disabled={busy} onChange={(e) => {
                  const v = voices.find((x) => x.voiceId === e.target.value);
                  if (v) put({ voiceId: v.voiceId, voiceName: v.name }, `Voice: ${v.name}`);
                }}>
                  <option value="" disabled>{voices.length ? 'Choose a voice…' : all ? 'No voices found' : 'No cloned voices found'}</option>
                  {view.voiceId && !voices.some((v) => v.voiceId === view.voiceId) && <option value={view.voiceId}>{view.voiceName ?? view.voiceId}</option>}
                  {voices.map((v) => <option key={v.voiceId} value={v.voiceId}>{v.name}{v.category ? ` (${v.category})` : ''}</option>)}
                </select>
                {(() => {
                  const v = voices.find((x) => x.voiceId === view.voiceId);
                  return v?.previewUrl ? <button className="btn" type="button" onClick={() => play(v.previewUrl!)}>▶ Preview</button> : null;
                })()}
              </div>
              <label className="check"><input type="checkbox" checked={all} onChange={(e) => { setAll(e.target.checked); loadVoices(e.target.checked); }} />
                Show all voices, not just my cloned ones</label>
            </>
          )}
        </div>

        <div className="host-step">
          <h3><span className="step-n">3</span> Model</h3>
          <select value={view.modelId} disabled={busy} onChange={(e) => put({ modelId: e.target.value }, 'Model changed')}>
            {view.models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
          <label className="check"><input type="checkbox" checked={view.live} disabled={busy || !view.hasKey || !view.voiceId}
            onChange={(e) => put({ live: e.target.checked }, e.target.checked ? 'Winners will be announced by name' : 'Winner announcements off')} />
            Announce winners by name as they win</label>
          <p className="help small">The "Winners" lines below stop just before the name. When you start the first round, a short clip of every player's name is made in this voice, so a win is announced the moment it happens. It needs the internet and a little ElevenLabs credit on the night.</p>
          {view.live && view.hasKey && view.voiceId && (
            <div className="row">
              <span className="hint">{view.names.total
                ? `Name clips: ${view.names.ready} of ${view.names.total} ready${view.names.busy ? ', making the rest…' : ''}`
                : 'Name clips: nobody has joined yet'}</span>
              <button className="btn" type="button" disabled={busy || view.names.busy || view.names.ready >= view.names.total}
                onClick={async () => {
                  setBusy(true);
                  try { setView(await api<HostView>('POST', '/admin/host/names')); toast('Making name clips', 'ok'); }
                  catch (e) { toast((e as Error).message); }
                  finally { setBusy(false); }
                }}>Make them now</button>
            </div>
          )}
          {view.names.error && <p className="help small">Name clips stopped: {view.names.error}</p>}
          <p className="help small">v4 and v3 act out the [excited], [whispers] and [laughs] cues in the scripts. Older models skip them.</p>
        </div>

        <div className="host-step">
          <h3><span className="step-n">4</span> Host on screen <span className="hint">optional</span></h3>
          <div className="row avatar-row">
            {view.avatarImageUrl ? <img className="avatar-pic" src={view.avatarImageUrl} alt="Host" /> : <div className="avatar-pic empty-pic">No picture</div>}
            <label className={`btn ${busy ? 'disabled' : ''}`}>
              {view.avatarImageUrl ? 'Change picture' : 'Upload picture'}
              <input type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={async (e) => {
                const f = e.target.files?.[0]; e.target.value = '';
                if (!f) return;
                setBusy(true);
                try { setView(await apiBytes<HostView>('PUT', '/admin/host/avatar-image', f, f.type || 'image/png')); toast('Picture saved', 'ok'); }
                catch (err) { toast((err as Error).message); }
                finally { setBusy(false); }
              }} />
            </label>
          </div>
          <p className="help small">Give an announcement a lip-synced video (e.g. HeyGen Avatar 6 in ElevenLabs, made from this picture and that
            announcement's audio) and the host pops up on the TV while he speaks, then slides away. Announcements without a video are voice only.
            Making the audio again removes the video, because it no longer matches.</p>
        </div>
      </div>
    </section>
  );
}

function Scripts({ view, setItem }: { view: HostView; setItem: (i: HostItem) => void }) {
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const cancel = useRef(false);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const todo = view.items.filter((i) => i.status === 'missing' || i.status === 'stale');
  const ready = view.items.filter((i) => i.status === 'ready').length;
  const withVideo = view.items.filter((i) => i.avatar === 'ready').length;
  const canMake = view.hasKey && !!view.voiceId;

  const makeAll = async () => {
    cancel.current = false;
    setProgress({ done: 0, total: todo.length });
    let done = 0;
    for (const it of todo) {
      if (cancel.current) break;
      try { setItem(await api<HostItem>('POST', '/admin/host/generate', { target: it.target })); }
      catch (e) { toast(`${it.group}, ${it.label}: ${(e as Error).message}`); break; }
      setProgress({ done: ++done, total: todo.length });
    }
    setProgress(null);
    if (done) toast(`Made ${done} announcement${done === 1 ? '' : 's'}`, 'ok');
  };

  const groups: { name: string; items: HostItem[] }[] = [];
  for (const it of view.items) {
    const g = groups.find((x) => x.name === it.group && x === groups[groups.length - 1]);
    if (g) g.items.push(it); else groups.push({ name: it.group, items: [it] });
  }

  return (
    <section className="panel">
      <div className="presets-head">
        <div>
          <h2>Announcements</h2>
          <p className="help">{ready} of {view.items.length} ready{withVideo ? `, ${withVideo} with the host on screen` : ''}. The scripts are drafted for you from your rounds. Edit anything you like, then make the audio.
            Press "Redraft" to rewrite one after changing the rounds.</p>
        </div>
        {progress
          ? <button className="btn" onClick={() => { cancel.current = true; }}>Making {progress.done + 1} of {progress.total}… Stop</button>
          : <button className="btn btn-hot" disabled={!canMake || !todo.length} onClick={makeAll}
              title={!canMake ? 'Add your API key and choose a voice first' : undefined}>
              {todo.length ? `Make all audio (${todo.length})` : 'All audio made ✓'}
            </button>}
      </div>
      {groups.map((g) => (
        <div key={g.name + g.items[0].target} className="host-group">
          <h3>{g.name} <span className="hint">{g.items.filter((i) => i.status === 'ready').length} of {g.items.length} ready</span>
            {g.items.length > 20 && <button className="link" onClick={() => setOpen((o) => ({ ...o, [g.name]: !o[g.name] }))}>{open[g.name] ? 'Hide' : 'Show all'}</button>}</h3>
          {(g.items.length <= 20 || open[g.name]) && g.items.map((it) => <ScriptCard key={it.target} it={it} canMake={canMake} busyAll={!!progress} onChange={setItem} />)}
        </div>
      ))}
    </section>
  );
}

function ScriptCard({ it, canMake, busyAll, onChange }: {
  it: HostItem; canMake: boolean; busyAll: boolean; onChange: (i: HostItem) => void;
}) {
  const [text, setText] = useState(it.text);
  const [busy, setBusy] = useState<'' | 'save' | 'make' | 'video'>('');
  const [watching, setWatching] = useState(false);
  useEffect(() => setText(it.text), [it.text]);
  const dirty = text !== it.text;

  const save = async (body: object) => {
    setBusy('save');
    try { const n = await api<HostItem>('PUT', '/admin/host/script', { target: it.target, ...body }); onChange(n); return n; }
    catch (e) { toast((e as Error).message); return null; }
    finally { setBusy(''); }
  };
  const make = async () => {
    if (dirty && !(await save({ text }))) return;
    setBusy('make');
    try { const n = await api<HostItem>('POST', '/admin/host/generate', { target: it.target }); onChange(n); if (n.url) play(n.url); }
    catch (e) { toast((e as Error).message); }
    finally { setBusy(''); }
  };

  const uploadVideo = async (f: File) => {
    setBusy('video');
    try { onChange(await apiBytes<HostItem>('POST', `/admin/host/avatar/${encodeURIComponent(it.target)}`, f, f.type || 'video/mp4')); toast('Video added', 'ok'); }
    catch (e) { toast((e as Error).message); }
    finally { setBusy(''); }
  };
  const removeVideo = async () => {
    if (!confirm('Remove the host video from this announcement? It will be voice only.')) return;
    setBusy('video');
    try { onChange(await api<HostItem>('DELETE', `/admin/host/avatar/${encodeURIComponent(it.target)}`)); setWatching(false); }
    catch (e) { toast((e as Error).message); }
    finally { setBusy(''); }
  };

  return (
    <div className={`script-card st-${it.status}`}>
      <div className="script-head">
        <strong>{it.label}</strong>
        <span className="script-status">
          {it.avatar === 'ready' && <span className="video-chip">🎬 On screen</span>}
          {it.avatar === 'stale' && <span className="video-chip stale">🎬 Video is for old audio</span>}
          {dirty ? '✎ Unsaved changes' : STATUS[it.status]}
        </span>
      </div>
      {watching && it.videoUrl && (
        <video className="avatar-preview" src={it.videoUrl} controls autoPlay
          ref={(v) => { if (v) { player.pause(); stopVideo = () => v.pause(); } }} onEnded={() => setWatching(false)} />
      )}
      <textarea value={text} rows={Math.min(8, Math.max(3, Math.ceil(text.length / 110)))}
        onChange={(e) => setText(e.target.value)} onBlur={() => { if (dirty) save({ text }); }} />
      <div className="script-actions">
        {it.url && <button className="btn btn-sm" onClick={() => play(it.url!)}>▶ Play</button>}
        <button className="btn btn-sm" disabled={!canMake || !!busy || busyAll || !text.trim()} onClick={make}>
          {busy === 'make' ? 'Making…' : it.status === 'ready' && !dirty ? 'Make again' : 'Make audio'}
        </button>
        <button className="btn btn-sm btn-ghost" disabled={!!busy || busyAll} onClick={() => {
          if (it.text.trim() && !confirm('Replace this script with a fresh draft?')) return;
          save({ redraft: true });
        }}>Redraft</button>
        <span className="spacer" />
        {it.videoUrl && <button className="btn btn-sm" onClick={() => setWatching((w) => !w)}>{watching ? '■ Hide video' : '▶ Video'}</button>}
        {it.url && (
          <label className={`btn btn-sm btn-ghost ${busy || busyAll ? 'disabled' : ''}`}>
            {busy === 'video' ? 'Uploading…' : it.videoUrl ? 'Replace video' : 'Add host video'}
            <input type="file" accept="video/mp4,video/webm" hidden disabled={!!busy || busyAll}
              onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) uploadVideo(f); }} />
          </label>
        )}
        {it.videoUrl && <button className="btn btn-sm btn-ghost" disabled={!!busy} onClick={removeVideo}>Remove video</button>}
      </div>
    </div>
  );
}
