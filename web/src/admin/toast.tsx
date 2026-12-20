import { useEffect, useState } from 'react';

type T = { id: number; msg: string; kind: 'error' | 'ok' };
let push: (t: T) => void = () => {};
let n = 0;
export function toast(msg: string, kind: 'error' | 'ok' = 'error') { push({ id: ++n, msg, kind }); }

export function ToastHost() {
  const [items, setItems] = useState<T[]>([]);
  useEffect(() => {
    push = (t) => {
      setItems((xs) => [...xs, t]);
      setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== t.id)), 4500);
    };
  }, []);
  return (
    <div className="toasts">
      {items.map((t) => <div key={t.id} className={`toast toast-${t.kind}`}>{t.msg}</div>)}
    </div>
  );
}
