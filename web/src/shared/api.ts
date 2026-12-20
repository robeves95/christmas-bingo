// Small fetch wrapper for the admin app.
const KEY = 'bb.token';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) { super(message); this.status = status; }
}

export const token = {
  get: () => localStorage.getItem(KEY) ?? '',
  set: (t: string) => localStorage.setItem(KEY, t),
  clear: () => localStorage.removeItem(KEY),
};

let onUnauthorized: () => void = () => {};
export function setUnauthorizedHandler(fn: () => void) { onUnauthorized = fn; }

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token.get()}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/auth/login') { token.clear(); onUnauthorized(); }
  if (!res.ok) throw new ApiError(data.error ?? `Request failed (${res.status})`, res.status);
  return data as T;
}

/** Sends a file's bytes as the request body (uploads that are not JSON). */
export async function apiBytes<T = unknown>(method: string, path: string, body: Blob, contentType: string): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method, headers: { 'Content-Type': contentType, Authorization: `Bearer ${token.get()}` }, body,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) { token.clear(); onUnauthorized(); }
  if (!res.ok) throw new ApiError(data.error ?? (res.status === 413 ? 'That file is too big.' : `Request failed (${res.status})`), res.status);
  return data as T;
}
