import { useEffect, useRef, useState } from 'react';
import type { PlayerView, PublicState } from '../../../shared/types.ts';

/** A live feed over SSE with polling fallback. `offset` = serverTime - localTime. */
function useFeed<T>(streamUrl: string | null, stateUrl: string, event: string, serverTime: (v: T) => number) {
  const [value, setValue] = useState<T | null>(null);
  const [online, setOnline] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const offset = useRef(0);

  useEffect(() => {
    if (!streamUrl) return;
    let es: EventSource | null = null;
    let poll: ReturnType<typeof setInterval> | null = null;
    let closed = false;
    const accept = (v: T) => {
      offset.current = serverTime(v) - Date.now();
      setValue(v);
      setOnline(true);
      setError(null);
    };
    const fetchOnce = async () => {
      try {
        const r = await fetch(stateUrl);
        const body = await r.json();
        // A ticket that is unknown or cancelled will never work: say so instead of retrying quietly.
        if (r.status === 404 || r.status === 410) { setError(body.error ?? 'Ticket not found.'); return; }
        if (!r.ok) throw new Error();
        accept(body);
      } catch { setOnline(false); }
    };
    es = new EventSource(streamUrl);
    es.addEventListener(event, (e) => accept(JSON.parse((e as MessageEvent).data)));
    es.onopen = () => { if (poll) { clearInterval(poll); poll = null; } };
    es.onerror = () => {
      setOnline(false);
      void fetchOnce();
      if (!poll && !closed) poll = setInterval(fetchOnce, 3000);
    };
    // Phones sleep: catch up the moment the page is looked at again.
    const wake = () => { if (document.visibilityState === 'visible') void fetchOnce(); };
    document.addEventListener('visibilitychange', wake);
    // Cloud Run ends long requests eventually; EventSource reconnects by itself.
    return () => { closed = true; es?.close(); if (poll) clearInterval(poll); document.removeEventListener('visibilitychange', wake); };
  }, [streamUrl, stateUrl]);

  return { value, setValue, online, error, offset };
}

/** What the TV shows. */
export function useLiveState() {
  const { value, online, offset } = useFeed<PublicState>('/api/public/stream', '/api/public/state', 'state', (s) => s.serverTime);
  return { state: value, online, offset };
}

/** One player's phone: the public state plus their own card. */
export function usePlayerView(code: string | null) {
  const c = code ? encodeURIComponent(code) : '';
  const { value, setValue, online, error, offset } =
    useFeed<PlayerView>(code ? `/api/play/${c}/stream` : null, `/api/play/${c}`, 'view', (v) => v.state.serverTime);
  return { view: value, setView: setValue, online, error, offset };
}

/** Re-renders every `ms` and returns the server's clock. */
export function useServerNow(offset: { current: number }, ms = 250) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), ms);
    return () => clearInterval(t);
  }, [ms]);
  return Date.now() + offset.current;
}
