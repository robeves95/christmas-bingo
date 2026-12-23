import { useEffect, useRef, useState } from 'react';
import type { PlayerView, PublicState } from '../../../shared/types.ts';

/** A live feed over SSE with polling fallback. `offset` = serverTime - localTime. */
export function useFeed<T>(streamUrl: string | null, stateUrl: string, event: string, serverTime: (v: T) => number) {
  const [value, setValue] = useState<T | null>(null);
  const [online, setOnline] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const offset = useRef(0);

  useEffect(() => {
    if (!streamUrl) return;
    let es: EventSource | null = null;
    let poll: ReturnType<typeof setInterval> | null = null;
    let closed = false;
    let newest = 0;
    const accept = (v: T) => {
      // A slow fetch can land after a newer live update: never go backwards.
      if (serverTime(v) < newest) return;
      newest = serverTime(v);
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
    let heard = Date.now();
    const connect = () => {
      es?.close();
      heard = Date.now();
      es = new EventSource(streamUrl);
      es.addEventListener(event, (e) => { heard = Date.now(); accept(JSON.parse((e as MessageEvent).data)); });
      es.addEventListener('ping', () => { heard = Date.now(); });
      es.onopen = () => { heard = Date.now(); if (poll) { clearInterval(poll); poll = null; } };
      es.onerror = () => {
        setOnline(false);
        void fetchOnce();
        if (!poll && !closed) poll = setInterval(fetchOnce, 3000);
      };
    };
    connect();
    // The server pings every 15 seconds. Silence for much longer means the connection died without
    // saying so (a phone that hopped wifi, or slept): fetch the latest and connect afresh.
    const watchdog = setInterval(() => {
      if (closed || Date.now() - heard < 40_000) return;
      void fetchOnce();
      connect();
    }, 5000);
    // Phones sleep: catch up the moment the page is looked at again.
    const wake = () => {
      if (document.visibilityState !== 'visible') return;
      void fetchOnce();
      if (Date.now() - heard > 20_000) connect();
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    // Cloud Run ends long requests eventually; EventSource reconnects by itself.
    return () => {
      closed = true; es?.close(); clearInterval(watchdog); if (poll) clearInterval(poll);
      document.removeEventListener('visibilitychange', wake); window.removeEventListener('online', wake);
    };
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
