import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.ts';
import { FileStore, LocalMediaStore } from './store/file.ts';
import type { MediaStore, Store } from './store/types.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

const bucket = process.env.MEDIA_BUCKET;
let store: Store;
let media: MediaStore;
if (bucket) {
  const { FirestoreStore, GcsMediaStore } = await import('./store/gcp.ts');
  store = new FirestoreStore(process.env.FIRESTORE_DATABASE);
  media = new GcsMediaStore(bucket);
  console.log(`Using Firestore + gs://${bucket}`);
} else {
  const dataDir = process.env.DATA_DIR ?? path.join(root, '.data');
  store = new FileStore(dataDir);
  media = new LocalMediaStore(dataDir);
  console.log(`Using local storage in ${dataDir}`);
}

const password = process.env.ADMIN_PASSWORD ?? (process.env.NODE_ENV === 'production' ? '' : 'bongo');
if (!password) console.warn('ADMIN_PASSWORD is not set: admin login is disabled.');
const secret = process.env.SESSION_SECRET ?? (password ? `bb:${password}` : randomBytes(32).toString('hex'));

const { app } = await createApp({
  store, media, password, secret, webDir: path.join(root, 'dist'), publicUrl: process.env.PUBLIC_URL ?? '',
});
const port = Number(process.env.PORT ?? 8080);
app.listen(port, () => console.log(`Bongo Bingo listening on :${port}`));
