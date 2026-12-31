# GramTV

One TV that plays familiar shows by itself: switched on, it plays what the schedule says, with no menus. The schedule is made on a page in a browser of the home network.

It is a tool for one home, beside Orochi Player and never part of it. How the parts fit together, and the words used here, are in [API.md](API.md).

## The server

It needs Node 24 and a Codename: Kaiju that runs already. There is nothing to install with it and nothing to build.

On the computer that is always on, in a checkout of this repo:

```bash
tools/GramTV/server/gramtv.sh install
```

It starts now, and with the computer from then on. Then open `http://gramtv.local:1941` (or `http://<that computer>:1941`) and:

1. Under **Settings**, paste the install link of a Biome that only this TV uses. The TV gets its videos from the address in this link, so it has to be the one on the home network, not `localhost`.
2. Click **Build my week** and pick the shows. A star makes one a favorite, for the peak hours and more often. A clock makes it must-watch, on at a time you set. Choose from when to when the TV is watched, and the whole week stands there as a proposal: a click on a show swaps it, **Shuffle** makes another one. Then put it on the schedule. With **Repeat every week** on, the weeks to come fill themselves, four ahead, and are locked in.
3. Change what you like. A click on a free time asks for a show. A click on a block shows its days, time and length, and each choice counts at once. Blocks can be dragged, and pulled at their lower edge. The cross on a block takes it off, and so does Delete on the one that was clicked, or on several that were clicked with Shift. A block's panel can take its show off everywhere, or open the show's own page (**Seasons, episodes & pick…**) to read about the show and its episodes, set which season or episode to start at, skip seasons, check an episode, or pick one episode for a single slot. **Undo** and Ctrl+Z take back one change after the other. While the weeks repeat, a change is for its week only, until you click **From now on**.
4. Give a few shows a life ring: they are the **safety net**. They take turns, one episode each, when nothing is scheduled and when a show fails again and again. Without them the TV can have nothing to play.
5. **Lock In** checks in the background that Codename: Kaiju has something to play for every episode of the week, day or month that is shown. It asks Codename: Kaiju's Survey, which downloads nothing. While the Survey is switched off there, it is as if somebody pressed play on each. A Codename: Kaiju without the Survey needs an update first. A block with a green check is ready; one with a red cross has nothing to play for now, and is looked at again by itself after an hour and then once a day. The line beside it says what it looks for, how many are ready and how long it still takes.

The bar at the bottom shows what the TV does. It can skip the episode, go to what the schedule has for this moment, and turn the subtitles on or off; its last problems are behind it. Under **Settings** are also the greetings and the signature of the cards, the break between episodes, and the rest after each check.

| Command | What it does |
|---|---|
| `gramtv.sh start`, `stop`, `restart` | What they say. `restart` takes a second or two. |
| `gramtv.sh update` | Gets the newest version and restarts. |
| `gramtv.sh status`, `log` | How it does, and what it wrote down. |

`GRAMTV_TRY=1` before any of these is a second one beside the real one, on port 1942 with a state of its own.

### Settings from outside

| Variable | Without it |
|---|---|
| `GRAMTV_PORT` | 1941 |
| `GRAMTV_STATE`: the folder of the state file | `~/.local/state/gramtv` |
| `GRAMTV_TITLES`: the site with the shows | Cinemeta |
| `GRAMTV_SUBTITLES`: the add-on with the subtitles | OpenSubtitles, as Stremio asks it |

`gramtv.sh install` keeps the first two for the service.

The state file, `state.json` in that folder, holds everything: the install link (a key: only its owner can read the file), the shows with their episodes, the blocks, the safety net, what the cards say, which episode comes next, and what Lock In found out. Blocks that are over for 8 weeks are dropped. Under `settings` it has every limit and pause, such as `huntMs`, the longest hunt for one episode of the TV, and `checkHuntMs`, that of a check. To change one: stop the server, edit the file, start it.

### Who can use it

Anyone on the home network, without a password. It is not made to be reached from the internet. It answers only under the computer's own name or an address, so that a web site somebody at home visits cannot reach it through the browser.

### Working on it

```bash
cd tools/GramTV/server
node --test test/tv.test.ts     # one file
bash ../check.sh                # everything, as GitHub does
```

The types are for the editor and for `tsc --noEmit`. For the latter, install `typescript` and `@types/node` in a folder outside this repo, and give `tsc` its `node_modules/@types` as `--typeRoots`.

| Where | What |
|---|---|
| `main.ts` | Starts it with the settings from outside. |
| `src/` | The modules of API.md, and `app.ts`, which puts them together. `http.ts` is who may ask, `ask.ts` reads what others answer. |
| `src/routes/` | `calendar.ts`: shows, blocks, copies and the check of an episode. `lockin.ts`: Lock In and its pace. `now.ts`: the Now Playing bar. `settings.ts`: the install link, the safety net and the cards. `plan.ts`: what Build my week keeps. `tv.ts`: the TV's calls. |
| `web/` | Plain HTML, CSS and JavaScript, and Inter, the letters of Orochi Player, with its licence. `calendar.js` puts the main page together: `day-grid.js` (week and day), `month.js`, `panel.js` (one show or block), `chooser.js` with `search.js` (choosing a show), `builder.js` and `build-week.js` (Build my week: its first step, and the proposal), `copy.js`, `lockin.js` and `drag.js`. `now.js` is the bar at the bottom, `settings.js` the settings page. `plan.js` and `safety-net.js` hold the marks of the shows, `layers.js` closes what is open, `said.js` says what was done and undoes it, `times.js` finds free times, `page.js` is what all of them use. |
| `test/harness/` | What a test starts with: `home(t)` gives the real server on a free port, a stand-in Hub with an answer of its own for each episode, stand-ins of Cinemeta and of the OpenSubtitles add-on with made-up shows and subtitles, a clock the test sets, and a folder of its own. `StandInTv` plays the TV's part by itself. `browse(t, url)` opens the page in Chrome. |

What the modules promise each other:

- `schedule.ts` works on the state it is given. `blockAt` is what is on at a moment, `blockFor` the block an episode that begins then belongs to, `nextEpisode` what a show goes on with, and `pass` moves it on once an episode was used. `ahead` is the same rule for every block to come: the page shows it, and Lock In checks it. `onOffer` is the one place that says which episodes of a show come into question, and so what is passed over.
- `lockin.ts` keeps no list of what is left to check: it asks `ahead` again after each answer, so a changed schedule, a restart and an episode that played meanwhile need nothing of their own.
- `repeat.ts` fills the weeks to come from the week that repeats, and only where they are free. `onward` makes one change count in all of them.
- `routes/calendar.ts` changes the schedule in one place, `change`: all of it or nothing, and it remembers how to take it back.
- `playback.ts` decides whose turn it is in one place, `#inTurn`. It asks `schedule.ts` for the episode and `hub.ts` for its video. A show of the safety net has no block, also when it stands in for one. `safetyNet` in the state is the order of their turns: `#use` puts a show at its end.
- `remote.ts` is the TV as the page sees it: its heartbeats, and which button was heard and done. `current` is the one answer to what the TV has.
- `hub.ts` has one queue. `hunt` is for the TV and goes first; from then on, `available` waits until playback calls `release`.
- `subtitles.ts` looks for a subtitle once `hub.ts` has a video, within the spare headroom before prewarm (at least `subtitleMs`, up to 30 seconds). `copy.ts` finds out what is played: the hash, the length and the title from the two ends of the file, and the releases on the Hub's list that are of its size. `srt.ts` reads and cleans a text. `fit.ts` decides: made for this file, or for this release, or a clear majority of at least 3 independent groups (at least 3-to-1 over any other timing) agreeing on the times for this kind of copy and this length. Otherwise there is none. The add-on is sent the episode's number, the file's hash and its size, and nothing else. What was found is only in memory, for the 10 newest Plays; after a restart `playback.ts` has it looked up again for the episode that is prepared.
- `store.ts`: `change` is for what somebody asked for, and throws when it cannot be written. `note` is for what happened, and counts anyway.
