import { useEffect } from 'react';

type Lock = EventTarget & { released: boolean; release(): Promise<void> };

/** Keeps the screen awake while `active` (where the browser allows it). */
export function useWakeLock(active = true) {
  useEffect(() => {
    if (!active) return;
    let lock: Lock | null = null;
    let gone = false;
    let asking = false;
    const nav = navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<Lock> } };
    const get = () => {
      if (gone || asking || document.visibilityState !== 'visible' || !nav.wakeLock || (lock && !lock.released)) return;
      asking = true;
      nav.wakeLock.request('screen')
        .then((l) => { if (gone) void l.release().catch(() => undefined); else lock = l; })
        .catch(() => undefined)
        .finally(() => { asking = false; });
    };
    get();
    // The browser drops it whenever the page is hidden, and may refuse it at first: ask again.
    const again = setInterval(get, 30_000);
    document.addEventListener('visibilitychange', get);
    return () => {
      gone = true;
      clearInterval(again);
      document.removeEventListener('visibilitychange', get);
      void lock?.release().catch(() => undefined);
    };
  }, [active]);
}
