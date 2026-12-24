// Production store: Firestore for state, Cloud Storage for media.
import { Firestore } from '@google-cloud/firestore';
import { Storage } from '@google-cloud/storage';
import type { Config, HostSettings, Meta, Round, Song, Ticket, Night, Jukebox } from '../../shared/types.ts';
import { emptyDB, type DB, type Secrets } from '../engine.ts';
import type { MediaStore, Store } from './types.ts';

const P = process.env.FIRESTORE_PREFIX ?? 'bb_';

export class FirestoreStore implements Store {
  private fs: Firestore;
  constructor(databaseId?: string) {
    this.fs = new Firestore({ databaseId: databaseId || undefined, ignoreUndefinedProperties: true });
  }
  private settings() { return this.fs.collection(`${P}settings`); }
  private rounds() { return this.fs.collection(`${P}rounds`); }
  private tickets() { return this.fs.collection(`${P}tickets`); }
  private marks() { return this.fs.collection(`${P}marks`); }

  async load(): Promise<DB> {
    const db = emptyDB();
    const [cfg, meta, host, secrets, songs, rounds, tickets, marks, night, jukebox] = await Promise.all([
      this.settings().doc('config').get(),
      this.settings().doc('meta').get(),
      this.settings().doc('host').get(),
      this.settings().doc('secrets').get(),
      this.settings().doc('songs').get(),
      this.rounds().get(),
      this.tickets().get(),
      this.marks().get(),
      this.settings().doc('night').get(),
      this.settings().doc('jukebox').get(),
    ]);
    if (cfg.exists) db.config = { ...db.config, ...(cfg.data() as Config) };
    if (meta.exists) db.meta = { ...db.meta, ...(meta.data() as Meta) };
    if (host.exists) db.host = { ...db.host, ...(host.data() as HostSettings) };
    if (jukebox.exists) db.jukebox = { ...db.jukebox, ...(jukebox.data() as Jukebox) };
    if (night.exists) db.night = { ...db.night, ...(night.data() as Night) };
    if (secrets.exists) db.secrets = { ...db.secrets, ...(secrets.data() as Secrets) };
    if (songs.exists) db.songs = (songs.data() as { songs: Song[] }).songs ?? db.songs;
    if (!rounds.empty) db.rounds = rounds.docs.map((d) => d.data() as Round);
    db.tickets = tickets.docs.map((d) => d.data() as Ticket);
    for (const d of marks.docs) db.marks[d.id] = (d.data() as { marks: Record<string, number[]> }).marks ?? {};
    return db;
  }
  async saveConfig(c: Config) { await this.settings().doc('config').set(c); }
  async saveMeta(m: Meta) { await this.settings().doc('meta').set(m); }
  async saveHost(h: HostSettings) { await this.settings().doc('host').set(h); }
  async saveSecrets(s: Secrets) { await this.settings().doc('secrets').set(s); }
  async saveJukebox(j: Jukebox) { await this.settings().doc('jukebox').set(j); }
  async saveNight(n: Night) { await this.settings().doc('night').set(n); }
  async saveSongs(songs: Song[]) { await this.settings().doc('songs').set({ songs }); }
  async saveRound(r: Round) { await this.rounds().doc(r.id).set(r); }
  async replaceRounds(rounds: Round[]) {
    const batch = this.fs.batch();
    const snap = await this.rounds().get();
    snap.docs.forEach((d) => batch.delete(d.ref));
    rounds.forEach((r) => batch.set(this.rounds().doc(r.id), r));
    await batch.commit();
  }
  async saveTicket(t: Ticket) { await this.tickets().doc(t.id).set(t); }
  async saveMarks(roundId: string, marks: Record<string, number[]>) { await this.marks().doc(roundId).set({ marks }); }
  private async clear(col: FirebaseFirestore.CollectionReference) {
    const w = this.fs.bulkWriter();
    const snap = await col.get();
    snap.docs.forEach((d) => w.delete(d.ref));
    await w.close();
  }
  async deleteAllTickets() { await this.clear(this.tickets()); }
  async deleteAllMarks() { await this.clear(this.marks()); }
}

export class GcsMediaStore implements MediaStore {
  private storage = new Storage();
  private cache = new Map<string, { url: string; expires: number }>();
  private bucket: string;
  constructor(bucket: string) {
    this.bucket = bucket;
  }

  async playbackUrl(objectPath: string): Promise<string> {
    const hit = this.cache.get(objectPath);
    if (hit && hit.expires - Date.now() > 3 * 60 * 60 * 1000) return hit.url;
    const expires = Date.now() + 12 * 60 * 60 * 1000;
    const [url] = await this.storage.bucket(this.bucket).file(objectPath).getSignedUrl({
      version: 'v4', action: 'read', expires,
    });
    this.cache.set(objectPath, { url, expires });
    return url;
  }

  async putObject(objectPath: string, data: Buffer, contentType: string) {
    this.cache.delete(objectPath);
    await this.storage.bucket(this.bucket).file(objectPath).save(data, { contentType, resumable: false });
  }

  async exists(objectPath: string) {
    const [ok] = await this.storage.bucket(this.bucket).file(objectPath).exists();
    return ok;
  }

  async list(prefix: string) {
    const [files] = await this.storage.bucket(this.bucket).getFiles({ prefix, delimiter: '/' });
    return files.map((f) => f.name);
  }

  async remove(objectPath: string) {
    this.cache.delete(objectPath);
    await this.storage.bucket(this.bucket).file(objectPath).delete({ ignoreNotFound: true });
  }
}
