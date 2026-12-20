// The two ready-made playlists for the music rounds: songs nearly everyone knows within a few seconds.
// No audio is kept in this repository. Put your own MP3 of each song in the media bucket's songs/
// folder under the file name shown in Admin → Songs, or upload it there.
//
// `start` is roughly where the well-known part begins on the usual single version. It is only used
// for full-length tracks: a file that is already a short clip plays from its beginning.
import type { Playlist, Song } from './types.ts';

export const SONGS_PREFIX = 'songs/';
export const PLAYLISTS: Playlist[] = [
  { key: 'christmas', name: 'Christmas number ones' },
  { key: 'party', name: 'Party anthems' },
];

/** "Last Christmas" + "Wham!" -> "Last Christmas - Wham.mp3" (nothing a shell or a bucket minds). */
export function fileNameFor(title: string, artist: string): string {
  const clean = (s: string) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/&/g, 'and')
    .replace(/[^A-Za-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  return `${clean(title)} - ${clean(artist)}.mp3`;
}

const CHRISTMAS: [string, string, number][] = [
  ['All I Want for Christmas Is You', 'Mariah Carey', 56],
  ['Last Christmas', 'Wham!', 18],
  ['Fairytale of New York', 'The Pogues & Kirsty MacColl', 82],
  ['Merry Xmas Everybody', 'Slade', 36],
  ['I Wish It Could Be Christmas Everyday', 'Wizzard', 38],
  ["Do They Know It's Christmas?", 'Band Aid', 150],
  ["Rockin' Around the Christmas Tree", 'Brenda Lee', 8],
  ["It's Beginning to Look a Lot Like Christmas", 'Michael Bublé', 12],
  ['Driving Home for Christmas', 'Chris Rea', 38],
  ['Step into Christmas', 'Elton John', 52],
  ['Wonderful Christmastime', 'Paul McCartney', 28],
  ["Santa Claus Is Comin' to Town", 'The Jackson 5', 10],
  ['Jingle Bell Rock', 'Bobby Helms', 8],
  ['Merry Christmas Everyone', "Shakin' Stevens", 50],
  ['Stop the Cavalry', 'Jona Lewie', 62],
  ['Mistletoe and Wine', 'Cliff Richard', 48],
  ['White Christmas', 'Bing Crosby', 16],
  ['Let It Snow! Let It Snow! Let It Snow!', 'Dean Martin', 8],
  ['Santa Baby', 'Eartha Kitt', 10],
  ['Feliz Navidad', 'José Feliciano', 12],
  ["It's the Most Wonderful Time of the Year", 'Andy Williams', 10],
  ['Happy Xmas (War Is Over)', 'John Lennon & Yoko Ono', 60],
  ['Lonely This Christmas', 'Mud', 55],
  ['Santa Tell Me', 'Ariana Grande', 50],
  ['Underneath the Tree', 'Kelly Clarkson', 48],
  ['Christmas (Baby Please Come Home)', 'Darlene Love', 12],
  ['Walking in the Air', 'Aled Jones', 20],
  ['Sleigh Ride', 'The Ronettes', 18],
  ['Rudolph the Red-Nosed Reindeer', 'Gene Autry', 30],
  ['Merry Christmas', 'Ed Sheeran & Elton John', 52],
];

const PARTY: [string, string, number][] = [
  ['Dancing Queen', 'ABBA', 20],
  ["Don't Stop Believin'", 'Journey', 188],
  ["Livin' on a Prayer", 'Bon Jovi', 92],
  ['Sweet Caroline', 'Neil Diamond', 60],
  ['Mr. Brightside', 'The Killers', 50],
  ['I Wanna Dance with Somebody', 'Whitney Houston', 62],
  ['Wannabe', 'Spice Girls', 12],
  ['Twist and Shout', 'The Beatles', 6],
  ["Don't Stop Me Now", 'Queen', 30],
  ['Uptown Funk', 'Mark Ronson ft. Bruno Mars', 66],
  ['Happy', 'Pharrell Williams', 24],
  ['Shake It Off', 'Taylor Swift', 40],
  ['Y.M.C.A.', 'Village People', 52],
  ['Come On Eileen', 'Dexys Midnight Runners', 62],
  ['Take On Me', 'a-ha', 52],
  ['Girls Just Want to Have Fun', 'Cyndi Lauper', 40],
  ['Wake Me Up Before You Go-Go', 'Wham!', 30],
  ["I'm Gonna Be (500 Miles)", 'The Proclaimers', 36],
  ['Angels', 'Robbie Williams', 66],
  ['Wonderwall', 'Oasis', 68],
  ['Reach', 'S Club 7', 40],
  ['...Baby One More Time', 'Britney Spears', 44],
  ['Macarena', 'Los del Río', 30],
  ['Hey Ya!', 'OutKast', 36],
  ['Crazy in Love', 'Beyoncé', 16],
  ["You're the One That I Want", 'John Travolta & Olivia Newton-John', 38],
  ['Footloose', 'Kenny Loggins', 40],
  ['I Will Survive', 'Gloria Gaynor', 38],
  ["Stayin' Alive", 'Bee Gees', 44],
  ['Is This the Way to Amarillo', 'Tony Christie', 44],
];

export function defaultSongs(): Song[] {
  let id = 0;
  const make = (list: string) => ([title, artist, start]: [string, string, number]): Song =>
    ({ id: ++id, list, title, artist, fileName: fileNameFor(title, artist), start });
  return [...CHRISTMAS.map(make('christmas')), ...PARTY.map(make('party'))];
}
