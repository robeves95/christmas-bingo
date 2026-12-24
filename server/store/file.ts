// Local development store: one JSON file + a folder of media.
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Config, HostSettings, Meta, Round, Song, Ticket, Night, Jukebox } from '../../shared/types.ts';
import { emptyDB, type DB, type Secrets } from '../engine.ts';
import type { MediaStore, Store } from './types.ts';

export class FileStore implements Store {
  private db: DB = emptyDB();
  private file: string;
  private pending: Promise<void> = Promise.resolve();

  constructor(dir: string) {
    this.file = path.join(dir, 'bongo-bingo.json');
  }

  async load(): Promise<DB> {
    try {
      const saved = JSON.parse(await readFile(this.file, 'utf8')) as DB;
      const base = emptyDB();
      this.db = {
        ...base, ...saved,
        config: { ...base.config, ...saved.config },
        meta: { ...base.meta, ...saved.meta },
        host: { ...base.host, ...saved.host },
        secrets: { ...base.secrets, ...saved.secrets },
        night: { ...base.night, ...saved.night },
        jukebox: { ...base.jukebox, ...saved.jukebox },
      };
    } catch {
      this.db = emptyDB();
    }
    // Hand out a deep copy: the server owns its in-memory DB, we keep our own for writing.
    return structuredClone(this.db);
  }

  private flush(): Promise<void> {
    const snapshot = JSON.stringify(this.db, null, 2);
    this.pending = this.pending.then(async () => {
      await mkdir(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      await writeFile(tmp, snapshot);
      await rename(tmp, this.file);
    });
    return this.pending;
  }

  async saveConfig(c: Config) { this.db.config = structuredClone(c); await this.flush(); }
  async saveMeta(m: Meta) { this.db.meta = structuredClone(m); await this.flush(); }
  async saveHost(h: HostSettings) { this.db.host = structuredClone(h); await this.flush(); }
  async saveSecrets(s: Secrets) { this.db.secrets = structuredClone(s); await this.flush(); }
  async saveJukebox(j: Jukebox) { this.db.jukebox = structuredClone(j); await this.flush(); }
  async saveNight(n: Night) { this.db.night = structuredClone(n); await this.flush(); }
  async saveSongs(songs: Song[]) { this.db.songs = structuredClone(songs); await this.flush(); }
  async saveRound(r: Round) {
    const i = this.db.rounds.findIndex((x) => x.id === r.id);
    if (i >= 0) this.db.rounds[i] = structuredClone(r); else this.db.rounds.push(structuredClone(r));
    await this.flush();
  }
  async replaceRounds(rounds: Round[]) { this.db.rounds = structuredClone(rounds); await this.flush(); }
  async saveTicket(t: Ticket) {
    const i = this.db.tickets.findIndex((x) => x.id === t.id);
    if (i >= 0) this.db.tickets[i] = structuredClone(t); else this.db.tickets.push(structuredClone(t));
    await this.flush();
  }
  async deleteAllTickets() { this.db.tickets = []; await this.flush(); }
  async saveMarks(roundId: string, marks: Record<string, number[]>) { this.db.marks[roundId] = structuredClone(marks); await this.flush(); }
  async deleteAllMarks() { this.db.marks = {}; await this.flush(); }
}

/** Media on local disk, served from /media. */
export class LocalMediaStore implements MediaStore {
  private dir: string;
  constructor(dir: string) {
    this.dir = dir;
  }

  filePath(objectPath: string): string {
    const p = path.normalize(path.join(this.dir, objectPath));
    if (!p.startsWith(path.normalize(this.dir) + path.sep)) throw new Error('bad path');
    return p;
  }

  async playbackUrl(objectPath: string) { return `/media/${objectPath.split('/').map(encodeURIComponent).join('/')}`; }
  async remove(objectPath: string) { await rm(this.filePath(objectPath), { force: true }); }
  async putObject(objectPath: string, data: Buffer) {
    const p = this.filePath(objectPath);
    await mkdir(path.dirname(p), { recursive: true });
    await writeFile(p, data);
  }
  async exists(objectPath: string) { return existsSync(this.filePath(objectPath)); }
  async list(prefix: string) {
    try { return (await readdir(this.filePath(prefix))).map((f) => prefix + f); } catch { return []; }
  }
}
