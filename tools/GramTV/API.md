# GramTV: how the parts fit

GramTV is a tool for one home and lives under `tools/`, so no clean copy of Orochi Player ever holds it.

One home server decides everything. The TV app plays what it is given and reports back. Change an agreement here first, then on both sides.

## Parts

| Folder | What |
|---|---|
| `server/` | The schedule server: Node 24, TypeScript that Node runs as it is, no packages to install. |
| `server/web/` | The web page: plain HTML, CSS and JavaScript, no build step. |
| `tv/` | The Android TV app: Kotlin and Media3. |
| `check.sh` | Every test of GramTV. GitHub runs it through `tools/brain/check.sh`. |

The server's modules, so that calendar work and playback work stay in different files:

| Module | Holds |
|---|---|
| `store` | The one state file: written whole to a second file, then renamed. Lives outside the repo, readable by its owner only. |
| `clock` | Now, today and block times in the server's own time zone. Tests set it. |
| `hub` | Everything said to the Hub: check the link, ask the Survey, list an episode, follow Pulse Hunt to a video. |
| `titles` | Search a show by name; its episodes in order, without specials; its usual length. |
| `schedule` | Blocks, copying, and which episode comes next for a show. |
| `subtitles` | Finds and serves a subtitle for a video that has none. |
| `lockin` | The background check of a schedule. |
| `playback` | What the TV plays now and why; failures; what the page's buttons ask for. |
| `routes/` | One file each for the calendar, the Now Playing bar and settings, and the TV. |

## Words

- **Block**: a show on one date from a start to an end time. An end at or before the start is on the next day. Blocks do not overlap. A block can also hold a one-off `pick` (one chosen episode that plays first in that block without advancing the show's pointer, set with `POST /api/blocks/pick`).
- **Show page**: `GET /api/show?id=<imdb id>&about=1` returns the show's episodes, next episode, skipped seasons, watched dates, remembered Lock In checks, and descriptions from Cinemeta. `POST /api/show/start` sets which episode comes next (skipping earlier seasons by default); `POST /api/show/skip` sets which seasons are skipped in normal order; `POST /api/shows/remove` removes a show from "Your shows" and its blocks, with Undo.
- **Play**: one showing of one episode on the TV, with a `playId`.
- **Safety net**: the shows that play when the schedule has nothing, any number of them. The page puts one in or takes it out with `POST /api/safety-net` `{"showId", "on": true | false}`, and `safetyNet` in `GET /api/settings` lists them, the next one first.
- **Fail**, **Flatline**, **Pulse Hunt**: as in the repo's `GLOSSARY.md`.

## The Hub

- The install link is `<base>/manifest.json`, whose `id` is `com.codenamekaiju.addon`. An episode's list is `<base>/stream/series/<imdb id>:<season>:<episode>.json`.
- Every address the Hub returns is put on the link's own scheme, host and port, and refused when its path is not under `<base>/`.
- There is nothing for an episode when its list is empty or the first address ends in `/never-plays`. Otherwise Pulse Hunt says whether there is.
- The first entry is Pulse Hunt. The server follows it by hand with plain `GET`, one step at a time (90 seconds a step, 600 steps), until the path ends in `/play/v`: that address goes to the TV. An entry that answers 200 itself is the video that says why nothing plays: a Fail.
- No answer, or a 5xx: the Hub is away. That is never a Fail of the episode. 401, 403 and 404: the link is refused, which the page says.
- The **Survey** is the Hub's answer to whether an episode has a sure Source, without a list, a download or a press of play: `GET <base>/survey/series/<imdb id>:<season>.json?episodes=<episode>`. The server asks for one episode at a time, and only for checks, never for the TV.
  - 200: `{"episodes": {"5": "yes" | "no" | "unknown"}, "searches": 2, "retryAfterS": 1320}`. `unknown`: an indexer could not be asked. `retryAfterS` can be missing.
  - 409 with `{"survey": "off"}`: it is switched off in the Hub. Only then does a check go the full way, as in Lock In below.
  - 404, while the manifest still answers: a Hub from before the Survey. The page says that it needs an update, and nothing is checked until then.
- Each list asked for costs indexer searches and makes the Hub fetch a copy, and it stops what the same link was preparing and nobody pressed yet. So the server asks for one list at a time, and the TV always goes first: Lock In stands still while an episode for the TV is being prepared, until that one has started playing.
- The install link holds a key. It is never logged, and the page gets it back only shortened.

## The TV's calls

JSON over HTTP. Times are milliseconds. An unknown field is ignored.

### `POST /api/tv/next`

`{"after": "<playId>" | null, "inMs": 0, "wake": true | false}`: what to play once `after` is over, or now. `inMs` is how long until that would start, the Up Next break included: the server chooses by the clock at that moment. `wake` is true on the first call after the app came to the front (power on, wake, app start).

The same question gives the same Play until it has started, failed or been dropped, so asking again is safe. It answers at once:

- `{"state": "ready", "play": {"playId", "show", "season", "episode", "title", "url", "subtitle"}, "settings"}`. `subtitle` is `{"url", "hearingImpaired"}` or null (see Subtitles).
- `{"state": "preparing", "show", "retryMs", "settings"}`: show "Up Next: <show>" and ask again.
- `{"state": "waiting", "retryMs", "settings"}`: the Hub is away, or nothing is set up. Show "One moment..." and ask again.

An episode that fails while the server prepares it is skipped there; the TV only sees `preparing` for longer.

A Play that is prepared is thrown away and chosen anew when it is no longer right: its block was edited, its show was given up, or somebody pressed Skip Episode or Switch Now. A TV that has it already learns that by asking again, so it asks once more at `prewarmMs` before the start and takes what it gets then.

### `POST /api/tv/event`

`{"playId", "event": "started" | "ended" | "failed", "positionMs", "durationMs", "reason"}`. `reason` is a short plain text for the page. An event told twice counts once. The answer to `failed` can take up to 5 seconds, as the server first looks whether the Hub is there. An early end is `failed`: more than 5% of a known length was missing.

### `POST /api/tv/heartbeat`

`{"playId" | null, "state": "playing" | "upNext" | "loading" | "waiting" | "menu", "positionMs", "durationMs", "error" | null, "version"}`, every `heartbeatMs`.

Answer: `{"commands": [{"id", "do": "skip" | "skip-break" | "switch" | "reload"}], "settings"}`. A command is given until a later heartbeat carries `"done": ["<id>"]`, or the TV was asleep, or it went on by itself to the right Play. What a button leaves is what the TV has: the Play it told of last, or the one it got last and counts down to, also when that one was dropped here meanwhile. All four make the TV drop its current and its prepared Play and ask for the next one; `skip-break` starts the Up Next countdown first.

### `settings`

`{"subtitles": {"on": true, "language": "en", "preferHearingImpaired": true}, "prepareMs": 240000, "prewarmMs": 20000, "upNextMs": 180000, "welcomeMs": 60000, "card": {"greeting": "Good morning!", "signature": ""}, "stallMs": 20000, "retryMs": 15000, "heartbeatMs": 5000}`

They come with every answer, so the TV app holds no timing or choice of its own beyond the same defaults.

## From one episode to the next

1. `prepareMs` before the end the TV asks for the next episode, and again until it is `ready`. The server does all the slow work then: the Hub's list, Pulse Hunt, the subtitle.
2. The current episode plays to its last picture. Then the "Up Next" card shows the name of the show and counts down from `upNextMs`: 3 minutes, a setting from 0 to 5.
3. `prewarmMs` before the countdown ends the TV loads the episode's beginning, and at zero it plays at once. With a break shorter than that, it loads only once the episode before it is over. An episode that turns out broken is replaced behind the card. Only when none is ready at zero does the card stay, without the countdown, until one is.

**When the TV is turned on**, the card greets: the greeting for the time of day, "Up Next" with the show's name, and a countdown from `welcomeMs` (1 minute, a setting from 0 to 5), while the episode gets ready. At zero it plays, by the same rules as above.

`card.greeting` is chosen by the server's clock: morning from 4 AM, afternoon from noon, evening from 5 PM. The three greetings and the signature are settings on the page, typed there and never written in this repo, as they hold names. Every card carries the signature when there is one. The TV shows both exactly as they come.

A Fail, Skip Episode and Switch Now show the card without a countdown and play as soon as the episode is ready. The break counts as time in the schedule: Lock In fills a block with episodes and their breaks.

## Subtitles

Those inside the video always come first, as they are timed to that very copy. The TV takes the first of these that is there, in English:

1. SDH (hearing impaired) inside the video, as text.
2. Full text inside the video.
3. Pictures inside the video, SDH first.
4. The server's.

A forced track never stands in for a full one, but shows when there is nothing else. Commentary, signs and songs never show. The server's is only for a video that has none. It comes from OpenSubtitles through the add-on that Stremio uses, chosen by how well it fits the copy being played: the exact file, then the same release group and kind (WEB, Blu-ray, DVD). One that nothing shows to fit is never used: no subtitles are better than wrong ones. Among those that fit equally well SDH wins, and whether one is SDH is also read from its text (sounds in brackets, speakers' names). It is served as UTF-8 SRT from `GET /api/tv/subtitle/<playId>`. When preparing ahead during a welcome or Up Next break, the search uses the spare headroom before prewarm (up to 30 seconds); for an immediate start it never holds up a ready video by more than `subtitleMs` (3 seconds), and nothing about it is ever a Fail. The module is `subtitles`.

## What plays

1. **Morning catch-up.** On the first `wake` of a date, when a Must-See block of that date is over by the moment the greeting is, and its show did not play in it: one episode of the earliest such block. Then the clock again. A wake before the date's first block begins does not count as the first, so a moment at 2 AM leaves the catch-up for the morning; nor does a TV that was left on past midnight count as turned on. The catch-up stays owed for that date until it started. One that breaks off is tried with the next episode, up to 3 Fails.
2. **The clock.** The block at the moment the episode would start, next episode from its beginning.
3. **No block then:** the safety net.
4. **After 3 Fails in a row** of a show in a block: the safety net has the rest of that block. The block's own show comes last there: it gets another chance after its rest, when no show of the safety net has anything.
5. **In the safety net** the shows take turns, one episode each: the one that waited longest is next, and a show that was just added is the first. One that Fails or is skipped gives its turn to the next at once. A show rests 10 minutes after 3 Fails in a row, and the others go on without it. It uses up no episode of a locked block, also when its show is on the schedule.
6. When none of them has anything, `waiting`; it never loops without a pause.

An episode always runs to its end; a block's end only decides what comes after. A block's first episode always plays, however late it begins, unless the block is over by then. Another one begins in it only when at least half of it, its break included, still fits. Otherwise the block after it begins at once, a few minutes early. A block that none follows directly goes on until its end. Lock In counts by the same rule (`blockFor` and `episodesIn` in `schedule`). So with blocks of half an hour and shows of 22 minutes each block has its one episode, or now and then two, and stays near its time all day. A Must-See block that went by while a long episode was still on is on right after it: late, but not lost. Intros and end credits are never skipped. A Play that started counts its episode as used. Shows go from the first episode to the last, then start again.

**What is a Fail.** An episode the Hub has nothing for, or that the TV tells `failed`. When the Hub is away it is none: the server asks the Hub's manifest before each hunt and after each `failed`, and an episode that did not start then stays the next one. But a Hub that answers at its manifest and goes silent on the same episode 3 times in a row makes that a Fail of the episode, so that one episode cannot hold the TV for ever. So does a Play the TV got at 3 wakes and never started.

**The buttons.** Skip Episode ends what the page shows, playing or prepared; it is no Fail. Switch Now leaves it for what the clock says now, and ends a catch-up. Both are refused when nothing could follow, as while the Hub is away, and while the TV is asleep. The TV is asleep after 3 missed heartbeats.

## Lock In

- Fills each block of the chosen dates with episodes, from the show's next one on, until their usual lengths cover the block, and checks each at the Hub, soonest first.
- A check asks the Hub's Survey about one episode. It asks for no list and presses play for nothing.
  - **Available**: `yes`. That is the green check.
  - **Nothing**: `no`. The next episode of the show takes its place.
  - **Cannot tell**: `unknown`, or no answer after `checkHuntMs` (60 seconds). The checks go on with other episodes. This one is asked again after `retryAfterS`, and not before, also when somebody clicks Lock In. Without it, after 10 minutes, then after 20, and so on. It never counts as nothing.
  - **The Survey is switched off in the Hub**: a full check, like somebody who presses play. It asks for the episode's list and follows Pulse Hunt until the Hub hands over the address of a video, which it never opens. An empty list, `/never-plays` and a Fail at the end of the hunt are nothing, and no end after `checkHuntMs` cannot tell. The page says "Full check: Survey is off in the Hub". Each check asks the Survey first, so the next one uses it once it is on again.
  - The Hub has no Survey yet: Lock In stands still until it was updated, and never presses play instead.
  - The Hub is away or refuses the link: that says nothing about the episode. Lock In waits and goes on.
- **A season whose first episode has nothing** is passed over at once, and one that had something, or is the only one, after 2 in a row with nothing: the show goes on with the next season's first episode that was not asked yet, and after the last season with the first one's. A round through the seasons that found nothing ends the search.
- **The shows take turns by their luck**: the more episodes in a row a show had nothing for, the further it goes behind the others, so that a long search holds nobody up. The page says which episode is asked for (`asks`). What was found fills the block, again from the first when needed. A block is flagged when nothing was found at all. What was found keeps its order, first to last.. The TV and a block that is not locked go by the same rule (`onOffer` in `schedule`).
- One check at a time. After each there is a rest, `checkPauseMs`: 5 seconds, a setting on the page. After nothing and after cannot tell it is twice that. There is no limit for a day: a whole month can be locked in at once. The page says how far it is and about how long it still takes, from how long the newest checks and their rests took.
- The TV goes first: what it asks for ends a check that is under way, which is asked again later, and Lock In stands still until the TV's episode plays.
- "Nothing" can change: something can turn up later, and in a full check it can also mean that the indexers refuse because they were asked too fast. So a flagged block is looked at again by itself: after an hour, then once a day until the block is over. A look asks for at most 10 episodes of the show, first those that were passed over, then those whose answer is the oldest. Lock In on a flagged block does that at once.
- Every answer is remembered for good, for blocks that are not locked too: nothing is searched twice, and copied weeks cost little. Only the looks at a flagged block ask again. A Fail while an episode is prepared for the TV is not kept at all. All of this survives a restart, and so does a Lock In that is under way.
- Editing a locked block unlocks that block only.

## What is kept

Blocks that are over stay for 8 weeks, to be copied. Then the server drops them as it saves. A block that the clock skips whole, in the night it goes forward, is refused, and a copy leaves it out.

After a restart the server goes on where it was: an episode that was being prepared is hunted for again, one that is ready keeps the Hub to itself until it plays, and its subtitle is looked up again.
