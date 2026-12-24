import type { Config, HostSettings, Meta, Night, Round, Song, Ticket, Jukebox } from '../../shared/types.ts';
import type { DB, Secrets } from '../engine.ts';

/** Persistence. The server keeps the whole night in memory and writes through. */
export interface Store {
  load(): Promise<DB>;
  saveConfig(c: Config): Promise<void>;
  saveMeta(m: Meta): Promise<void>;
  saveRound(r: Round): Promise<void>;
  /** Replaces the round list (rounds are only edited before the night starts). */
  replaceRounds(rounds: Round[]): Promise<void>;
  saveTicket(t: Ticket): Promise<void>;
  deleteAllTickets(): Promise<void>;
  saveSongs(songs: Song[]): Promise<void>;
  /** What every player has dabbed in one round. */
  saveMarks(roundId: string, marks: Record<string, number[]>): Promise<void>;
  deleteAllMarks(): Promise<void>;
  saveHost(h: HostSettings): Promise<void>;
  saveSecrets(s: Secrets): Promise<void>;
  saveNight(n: Night): Promise<void>;
  saveJukebox(j: Jukebox): Promise<void>;
}

/** Where songs, host audio and host videos live. */
export interface MediaStore {
  /** A URL a browser can play from (signed, cached). */
  playbackUrl(objectPath: string): Promise<string>;
  remove(objectPath: string): Promise<void>;
  putObject(objectPath: string, data: Buffer, contentType: string): Promise<void>;
  exists(objectPath: string): Promise<boolean>;
  /** Object names directly under a folder, e.g. list('songs/') -> ['songs/a.mp3', ...]. */
  list(prefix: string): Promise<string[]>;
}
