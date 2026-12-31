# GramTV

One TV that plays familiar shows by itself: switched on, it plays what the schedule says, with no menus. The schedule is made on a page in a browser of the home network.

It is a tool for one home, beside Orochi Player and never part of it. How the parts fit together, and the words used here, are in [API.md](API.md).

## The server

It needs Node 24 and a Codename: Kaiju that runs already. There is nothing to install with it and nothing to build.

On the computer that is always on, in a checkout of this repo:

```bash
tools/GramTV/server/gramtv.sh install
```

It starts now, and with the computer from then on. Then open `http://<that computer>:1350` and:

1. Under **Codename: Kaiju**, paste the install link of a Biome that only this TV uses. The TV gets its videos from the address in this link, so it has to be the one on the home network, not `localhost`.
2. Under **Fallback shows**, choose what plays outside scheduled hours, and what stands in for a show that fails again and again. Without them the TV can have nothing to play.
3. Under **Add a show**, search a show, choose it, and give it a date and its times. An end before the start is on the next day.

**Now playing** at the top shows what the TV does and its last problems, and has three buttons: Skip Episode, Switch Now (to what the schedule says at this moment) and the subtitles. Under **Cards on the TV** are the greetings, the signature and the break between episodes.

| Command | What it does |
|---|---|
| `gramtv.sh start`, `stop`, `restart` | What they say. `restart` takes a second or two. |
| `gramtv.sh update` | Gets the newest version and restarts. |
| `gramtv.sh status`, `log` | How it does, and what it wrote down. |

`GRAMTV_TRY=1` before any of these is a second one beside the real one, on port 1351 with a state of its own.

### Settings from outside

| Variable | Without it |
|---|---|
| `GRAMTV_PORT` | 1350 |
| `GRAMTV_STATE`: the folder of the state file | `~/.local/state/gramtv` |
| `GRAMTV_TITLES`: the site with the shows | Cinemeta |
| `GRAMTV_SUBTITLES`: the add-on with the subtitles | OpenSubtitles, as Stremio asks it |

`gramtv.sh install` keeps the first two for the service.

The state file, `state.json` in that folder, holds everything: the install link (a key: only its owner can read the file), the shows with their episodes, the blocks, the fallback shows, what the cards say, and which episode comes next. Under `settings` it has every limit and pause, such as `huntMs`, the longest hunt for one episode. To change one: stop the server, edit the file, start it.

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
| `src/routes/` | `calendar.ts`: shows, blocks and the check of an episode. `now.ts`: the Now Playing bar. `settings.ts`: the install link, the fallback shows and the cards. `tv.ts`: the TV's calls. |
| `web/` | `index.html` holds one element for each part of the page, and the script of the same name fills it. `page.js` is what all of them use, `show-picker.js` the search by name. |
| `test/harness/` | What a test starts with: `home(t)` gives the real server on a free port, a stand-in Hub with an answer of its own for each episode, stand-ins of Cinemeta and of the OpenSubtitles add-on with made-up shows and subtitles, a clock the test sets, and a folder of its own. `StandInTv` plays the TV's part by itself. `browse(t, url)` opens the page in Chrome. |

What the modules promise each other:

- `schedule.ts` works on the state it is given. `blockAt` is what is on at a moment, `nextEpisode` what a show goes on with, and `pass` moves it on once an episode was used.
- `playback.ts` decides whose turn it is in one place, `#inTurn`. It asks `schedule.ts` for the episode and `hub.ts` for its video. A fallback show has no block, also when it stands in for one.
- `remote.ts` is the TV as the page sees it: its heartbeats, and which button was heard and done.
- `hub.ts` has one queue. `hunt` is for the TV and goes first; from then on, `available` waits until playback calls `release`.
- `subtitles.ts` looks for a subtitle once `hub.ts` has a video, within `subtitleMs`. `copy.ts` finds out what is played: the hash, the length and the title from the two ends of the file, and the releases on the Hub's list that are of its size. `srt.ts` reads and cleans a text. `fit.ts` decides: made for this file, or for this release, or 3 groups that made theirs apart from each other agree on the times for this kind of copy and this length. Otherwise there is none. The add-on is sent the episode's number, the file's hash and its size, and nothing else. What was found is only in memory, for the 10 newest Plays.
- `store.ts`: `change` is for what somebody asked for, and throws when it cannot be written. `note` is for what happened, and counts anyway.
