# Bongo Bingo 🎅🪩

The Christmas Night bingo: part Bongo Bingo, part Rock & Roll music bingo, all on people's phones.

- **Buy a ticket at the front.** It prints on the receipt printer with its own QR code.
- **Scan it, type your name.** Your card for each round appears on your phone. Dab it yourself.
- **Hit BINGO.** The server checks your card. Right: your name goes up on the TV with confetti.
  Wrong: your name goes up on the TV with a forfeit.
- **One ticket plays every round.** The ticket money is the prize pot, shared out automatically.

Same tech as Race Night and Traitors: one small Node server, a TV page, an admin page and a phone page,
kept in step live. About 30 phones is well within what it handles.

| Page | Address | For |
| --- | --- | --- |
| Phones | `/` (or scan the ticket: `/t/<code>`) | players |
| TV | `/display` | the big screen and the speakers |
| Admin | `/admin` | whoever runs the night |
| Main screen | `/night` | the one TV page for the whole night: schedule, then whichever game is on |
| Host | `/night/admin` | switches the main screen between games, with every game's admin in a tab |
| Jukebox | `/jukebox` | Christmas Day music on the TV, in an eighties jukebox |
| Jukebox controls | `/jukebox/admin` | dinner or party list, play, skip, volume, add songs |

## The night (4 rounds, about an hour)

| # | Round | Game | Prizes |
| --- | --- | --- | --- |
| 1 | Christmas Crackers | Music bingo: Christmas number ones | line, full house |
| 2 | Eyes Down, Antlers Up | Classic 90-ball with all the calls ("two fat ladies…") | line, two lines, full house |
| 3 | Kitchen Disco | Music bingo: party anthems | line, full house |
| 4 | The Rave Round | Speed bingo: 9 numbers from 1–30, fast | full house (the biggest prize) |

Rounds, names, prize shares and silly bonus prizes can all be changed in **Admin → Rounds**.

## Before the night

1. **Deploy it** (below) and open `/admin`.
2. **Songs tab: add the music.** The app ships with two playlists of 30 very well-known songs but **no audio**
   (songs are copyrighted, so they can't live in this repo). Buy/download each track as an MP3 (Amazon Music and
   iTunes both sell them all), then drag the whole lot onto the Songs tab. Files are matched to songs by name
   ("Last Christmas - Wham!.mp3"; anything with the song title in the file name works).
   - Each song plays as a **20-second clip**. Upload ready-cut 20-second clips, or whole songs: for a whole song
     the clip starts at the "Clip starts at" second (pre-set to roughly the chorus; press ▶ to check, and adjust).
   - Swap any song you can't get: remove it and add another. A playlist needs at least 20.
3. **Till tab: set up the printer.** Use Chrome on the laptop at the door. Pick *USB receipt printer* (or
   Bluetooth/serial), press *Connect printer*, then *Test print*, and scan the test QR with a phone.
   No printer? Choose *No printer*: each sale shows its QR code on screen to scan instead.
4. **Settings tab:** ticket price, % to charity, the name of the night.
5. **Host tab (optional):** the ElevenLabs Virtual Host. Paste the API key, choose the voice, press
   *Make all audio*. He welcomes the room, introduces each round, calls all 90 numbers and shames false calls.
   Upload his photo and add lip-synced videos to any announcement to put him on screen. Tick
   *Announce winners by name* for winner shout-outs: the "Winners" lines end just before the name, and a short
   clip of each player's name is made as the first round starts, so a win is announced at once. Without a host the TV's built-in voice reads the numbers.
6. **Rehearse**, then **Settings → Start a new night** to clear the test tickets.

## Running it

1. TV: open `/display` in Chrome, full screen, and click once (browsers only allow sound after a click).
2. **Till:** press `1`–`5` to sell that many tickets. Each prints with its own QR code. One phone per ticket.
3. The TV lobby shows names as people join. When everyone's in, **Live → Close sales & start Round 1**.
   That closes ticket sales for good.
4. Each round: the TV explains it → **Eyes down** → songs/numbers call themselves (or pause and call by hand).
5. When someone hits BINGO correctly, calling stops and the TV celebrates. Press **Pay out & carry on**.
   Two winners on the same call? Split it, or hold a dance-off and pick one.
6. The Live tab lists who is closest, and what to pay each winner. If somebody has won and not noticed,
   press **Call it for them**. **Undo** steps back one move at a time: the last
   song or number (called by hand or automatically), the bingo that stopped the round, or the last pay-out. It also
   pauses automatic calling, so press **Call automatically** when you are ready.

Good to know: a phone that locks or loses the page just scans the ticket again and carries on. A wrong
BINGO locks that player's button for 10 seconds. Song titles stay hidden on the TV until the clip ends.

## The whole night on one screen

Bingo also looks after the TV for the rest of the night, so nobody has to change the address between games.

1. On the TV open **`night.fordycechristmas.app`**, full screen, and click once. It shows a Christmas schedule for the night.
2. On your laptop or phone open **`night.fordycechristmas.app/admin`** (same password as the Bingo admin).
3. Press a game, or **Next on the schedule**: the curtains close on the TV, the game is named, and they open on
   that game's own TV page. **Schedule** brings the schedule back, with what has been played ticked off.
4. **Before the show → Check everything** opens every game and lists any Bingo song with no music and any number the
   host has not recorded. It changes nothing.
5. Each game's own admin is a tab along the top, so everything is run from the one page. You log in to each
   game once in its tab.

While the main screen or this page is open, every game is visited every four minutes so none of them is asleep when
you switch to it, and the browser is asked to keep the TV's screen on. (A TV's own power-saving timer can still turn
it off: check its settings.)

`night.` is the same Bingo service under a second name (`deploy.sh` maps both); the pages are also at `/night` and
`/night/admin` on the Bingo address.

The schedule, the title and the address of each game are edited on the same page (Race Night, Traitors, Bingo and
Karaoke at `races.`, `traitors.`, `bingo.` and `karaoke.fordycechristmas.app` to begin with). A break with no game
is a line with "No game". The games are shown inside this page, started for you, so the one click on `/night`
covers the sound for all of them.

## The Fordyce Jukebox (Christmas Day)

Music for Christmas Day, played from YouTube inside a neon Christmas jukebox on the TV, with the song now playing
and the one up next on title strips underneath.

1. On the TV open **`jukebox.fordycechristmas.app`**, full screen, and click once.
2. On your phone open **`jukebox.fordycechristmas.app/admin`** (the Bingo admin password).
3. Pick **Christmas Dinner** (soft, familiar songs, quiet) or **Christmas Night** (Christmas hits and party anthems,
   loud) and press **Play**. Each list remembers its own volume.

- **Picking songs from phones:** the TV shows a QR code. Scanning it asks for a name, then lets the guest pick from
  the list or search for any song on YouTube; a pick joins the line and the TV shows whose pick it is. Songs found on
  YouTube play once and are not added to your list (switch **Any song from YouTube** off to keep guests to the list). One phone can have three songs waiting. Picking the first song starts the music;
  a jukebox the host has paused stays paused. Switch **Phone requests** off in the controls to hide the code.
- **Shuffle** fills the gaps between picks without repeating until most of the list has played. **Play next** and
  **Play now** in the controls jump the queue.
- **Crossfade:** each song fades into the next over twelve seconds. Captions are switched off.
- **Just the video:** YouTube's own furniture is kept off screen as far as possible. The picture is zoomed slightly so
  the logo and edges are cropped, a new song's picture waits five seconds (showing its name on the jukebox's own card)
  so YouTube's title has gone, and the old picture leaves before the end-of-video suggestions. Adverts cannot be hidden.
- **Songs:** about fifty starter songs in each list. To add your own, paste YouTube video links, or a link to a
  whole playlist (Public or Unlisted), in the controls; the names come from YouTube. A video that will not play
  (removed, or blocked from other sites by its owner) is skipped, marked and not offered again. If the wifi drops, the
  jukebox keeps asking for the next song until it gets it; a song stuck loading for a minute and a half is skipped
  but stays in the list.
- **Pictures:** add your own in the controls. They show on the jukebox's screen between songs and softly behind it.
- It is also one of the games on the night's main screen (`/night/admin`).

YouTube may show adverts. Signing in to YouTube with a Premium account in the TV's browser normally stops them.
Use one TV page at a time: every open one plays the music. Like `night.`, `jukebox.` is the same service under
another name, mapped by `deploy.sh`.

## Deploying (Google Cloud, project `race-night-app`)

```bash
ADMIN_PASSWORD='choose one' ./deploy/deploy.sh
```

That creates a Cloud Run service `bongo-bingo`, a private bucket for the songs, and its own secrets and
Firestore collections (prefix `bb_`). Race Night and Traitors are not touched. It then maps
**https://bingo.fordycechristmas.app** to it and adds the one DNS record (`bingo CNAME ghs.googlehosted.com.`).
Google takes 15–60 minutes to issue the certificate the first time.

The service runs in `europe-west1` because Cloud Run can't attach custom domains in `europe-west2`.

Optional: `./deploy/setup-github.sh` once, and every merge to `main` deploys itself.

## Developing

```bash
npm install
npm run dev        # API on :8080, web on :5173 (admin password: bongo)
npm test           # rules and API tests
npm run typecheck
npm run build && npm start   # production build on :8080
```

Needs Node 22.18 or newer (the server runs TypeScript directly). Without `MEDIA_BUCKET` everything is stored
in `.data/` on disk.

- `shared/` types, card dealing, the playlists, the bingo calls and forfeits
- `server/engine.ts` the rules (dealing, calling, checking claims, prize split); `server/app.ts` the API
- `web/src/play` phones · `web/src/display` TV · `web/src/admin` admin (Live, Till, Rounds, Songs, Host, Settings)
