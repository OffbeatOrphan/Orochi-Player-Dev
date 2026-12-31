// What the TV plays now, and why.
import { randomUUID } from 'node:crypto';

import { addDays, dateOf } from './clock.ts';
import type { Clock } from './clock.ts';
import type { Listed } from './copy.ts';
import type { Hub, HubProblem, Hunt } from './hub.ts';
import { blockFor, endsAt, nextEpisode, pass, startsAt } from './schedule.ts';
import type { EpisodeNumber, Turn } from './schedule.ts';
import type { State, Store } from './store.ts';
import type { Subtitles } from './subtitles.ts';
import type { Episode, Titles } from './titles.ts';

/** Why a show has its turn: a missed Must-See block, the clock, or the safety net, which plays when the schedule cannot. */
export type Why = 'catch-up' | 'block' | 'safety-net';

interface Choice extends Turn {
  why: Why;
}

/** One showing of one episode on the TV. */
export interface Play extends Choice, Episode {
  playId: string;
  show: string;
  /**
   * Preparing, ready and started follow each other. `ended`, `failed` and `skipped` are its end. `dropped` is one that
   * is not offered any more before the TV started it; the TV can still have it, and start it.
   */
  status: 'preparing' | 'ready' | 'started' | 'ended' | 'failed' | 'skipped' | 'dropped';
  /** Where the TV finds the video, once ready. It holds the install link's key. */
  url: string | null;
  /** While it is ready: the releases on the Hub's list, to look up its subtitle again after a restart. */
  listed?: Listed[];
  /** What went wrong, in plain words. */
  reason: string | null;
  /** When its status last changed. */
  at: number;
  /** When it was chosen, and the moment it was chosen for. */
  chosenAt: number;
  playsAt: number;
  /** How often the TV got it when it had just been switched on. */
  wakes: number;
  /** The Fails in a row before it, once it started. */
  before: Row | null;
}

/** The Fails in a row of one turn. */
interface Row {
  count: number;
  /** There were 3, so in its own block this show stands back behind the safety net. */
  broken: boolean;
  /** When the last 3 were full. */
  restedAt: number | null;
}

export interface Problem {
  at: number;
  what: string;
  /** Which episode, `null` when it was not about one. */
  episode: (EpisodeNumber & { show: string }) | null;
}

export interface PlaybackState {
  /** The newest Plays, oldest first. */
  plays: Play[];
  /** The newest rows of Fails, oldest first. */
  rows: (Turn & Row)[];
  /** The Play the TV got the last time it asked. It counts down to that one until it asks again, also when it is dropped here. */
  given: string | null;
  /** The last date the TV was turned on. */
  wokeOn: string | null;
  /** The missed Must-See block that is to be made up for. */
  owed: string | null;
  /** The blocks of yesterday and today whose show played. */
  shown: string[];
  /** The Must-See block that went by while an episode before it was still on, and is next. */
  late: string | null;
  /** The episode the Hub went silent on, and how often in a row. */
  silent: (EpisodeNumber & { showId: string; count: number }) | null;
  /** The newest problems, oldest first. */
  problems: Problem[];
}

export type Next = { state: 'ready'; play: Play } | { state: 'preparing'; show: string } | { state: 'waiting' };

export type TvEvent = 'started' | 'ended' | 'failed';

/** Whether a button could be obeyed: `same` and `nothing` say that the TV should rather go on with what it has. */
export type Obeyed = 'heard' | 'over' | 'same' | 'nothing';

const PLAYS_KEPT = 20;
const ROWS_KEPT = 20;
const PROBLEMS_KEPT = 20;
/** In a row, and the thing is given up: Fails of a show, silences of the Hub on an episode, falls of the TV app over it. */
const MOST_TRIES = 3;

/** No episode is longer than this, with its break. */
const LONGEST_MS = 3 * 60 * 60_000;

const HUB_PROBLEMS = {
  away: 'Codename: Kaiju did not answer.',
  refused: 'Codename: Kaiju does not know the install link any more.',
};

export class Playback {
  readonly #store: Store;
  readonly #clock: Clock;
  readonly #hub: Hub;
  readonly #titles: Titles;
  readonly #subtitles: Subtitles;
  /** The hunt that is under way for the Play that is being prepared. */
  #hunting: { playId: string; stop: AbortController } | null = null;
  /** Ends the search for a subtitle that a restart lost. */
  readonly #closing = new AbortController();
  /** The trouble with the Hub that is among the problems already. */
  #noted: HubProblem | null = null;

  constructor(store: Store, clock: Clock, hub: Hub, titles: Titles, subtitles: Subtitles) {
    this.#store = store;
    this.#clock = clock;
    this.#hub = hub;
    this.#titles = titles;
    this.#subtitles = subtitles;
  }

  // The TV

  /**
   * What to play in `inMs`, once the Play `after` is over, or now. It answers at once and prepares in the background.
   * `wake`: the TV was just turned on.
   */
  next(after: string | null, inMs: number, wake: boolean): Next {
    // Asking for what comes after a Play means that it had its turn, even when the TV's word of it got lost.
    if (after !== null && this.offered?.playId === after) this.#started(this.offered);
    const { prepareMs, upNextMs, welcomeMs } = this.#store.state.settings;
    const moment = this.#clock.now() + Math.min(inMs, Math.max(prepareMs + upNextMs, welcomeMs));
    if (wake) this.#woke(moment);
    else if (after !== null) this.#wentBy(moment);

    const offered = this.offered;
    if (offered && (this.#isStale(offered) || !this.#fits(offered, wake ? moment : null))) this.drop();
    else if (offered?.status === 'ready' && wake) this.#given(offered);
    if (!this.offered) this.#choose(moment);

    const play = this.offered;
    const given = play?.status === 'ready' ? play.playId : null;
    if (given !== this.#store.state.playback.given) this.#store.note(({ playback }) => (playback.given = given));
    if (play?.status === 'ready') return { state: 'ready', play };
    if (play && !this.#hunting) this.#hunt(play);
    return play && !this.#hub.problem ? { state: 'preparing', show: play.show } : { state: 'waiting' };
  }

  /** What the TV says about a Play. Told twice it counts once, and one that is not known counts for nothing. */
  async event(playId: string, event: TvEvent, reason: string): Promise<void> {
    if (!isOpen(this.play(playId))) return;
    const away = event === 'failed' && !(await this.#hub.answers());
    // Meanwhile it can have been told again.
    const play = this.play(playId);
    if (!isOpen(play)) return;
    if (event !== 'failed') this.#started(play);
    if (event === 'ended') this.#store.note(({ playback }) => update(playback, playId, { status: 'ended', at: this.#clock.now() }));
    if (event === 'failed') {
      if (away && (play.status === 'started' || !this.#silencesHub(play))) this.#interrupted(play, reason);
      else this.#failed(play, reason);
    }
    // While the next one is prepared already, the Hub works for that one.
    if (!this.offered) this.#hub.release();
  }

  /** Looks whether what is prepared is still right, and prepares the right thing if not. */
  refit(): void {
    const offered = this.offered;
    if (!offered || this.#isStale(offered) || this.#fits(offered)) return;
    this.drop();
    this.#prepare(offered.playsAt);
  }

  /** The Play that is prepared but did not start is not offered any more; its episode stays the next one of its show. */
  drop(): void {
    this.#putAside('dropped');
    this.#hub.release();
  }

  // The page

  /** The Play the TV gets for its question until it started, failed or was dropped. */
  get offered(): Play | null {
    return this.#store.state.playback.plays.find((play) => play.status === 'preparing' || play.status === 'ready') ?? null;
  }

  /** The last one the TV started, unless that came to its end. */
  get started(): Play | null {
    return this.#store.state.playback.plays.findLast((play) => play.status === 'started') ?? null;
  }

  /** What the TV counts down to, as far as it told. */
  get given(): Play | null {
    const play = this.play(this.#store.state.playback.given);
    return play?.status === 'ready' || play?.status === 'dropped' ? play : null;
  }

  play(playId: string | null): Play | null {
    return this.#store.state.playback.plays.find((play) => play.playId === playId) ?? null;
  }

  /** Ends a Play before its time, and prepares what the clock says now (or after the Up Next break when `withBreak` is true). */
  skip(playId: string, withBreak = false): Obeyed {
    const play = this.play(playId);
    if (!isOpen(play)) return 'over';
    const target = withBreak ? this.#clock.now() + this.#store.state.settings.upNextMs : this.#clock.now();
    const turn = this.#turn(target, { owed: play.why !== 'catch-up' });
    if (!turn) return 'nothing';
    if (this.offered?.playId === playId) this.#putAside('skipped');
    this.#store.note((state) => {
      if (play.status !== 'started') this.#use(state, play);
      if (play.why === 'catch-up') state.playback.owed = null;
      update(state.playback, playId, { status: 'skipped', at: this.#clock.now() });
    });
    if (withBreak) {
      if (this.offered) this.#putAside('skipped');
      this.#prepare(target);
    } else {
      this.#prepareNow();
    }
    return 'heard';
  }

  /** Leaves what the TV has, `playId`, for what the clock says now. */
  switchNow(playId: string | null): Obeyed {
    const play = this.play(playId);
    const turn = this.#turn(this.#clock.now(), { owed: false });
    if (!turn) return 'nothing';
    // Within the safety net any show is right: they take turns by themselves.
    const isRight = play?.showId === turn.showId || (play?.why === 'safety-net' && turn.why === 'safety-net');
    if (isOpen(play) && play.status !== 'dropped' && isRight) return 'same';
    if (isOpen(play) && this.offered?.playId !== playId) {
      this.#store.note(({ playback }) => update(playback, play.playId, { status: 'skipped', at: this.#clock.now() }));
    }
    this.#store.note(({ playback }) => (playback.owed = null));
    this.#prepareNow();
    return 'heard';
  }

  /** Why the TV has nothing to play, `null` when it has. */
  get waitsFor(): HubProblem | 'resting' | 'nothing' | null {
    if (this.#hub.problem) return this.#hub.problem;
    const now = this.#clock.now();
    if (this.offered || this.#turn(now)) return null;
    return this.#inTurn(now).length ? 'resting' : 'nothing';
  }

  /** Something the TV says went wrong. Mostly it told that with its Play already. */
  complaint(what: string): void {
    const { plays, problems } = this.#store.state.playback;
    if (plays.some((play) => play.reason === what) || problems.at(-1)?.what === sentence(what)) return;
    this.#store.note(({ playback }) => this.#problem(playback, what, null));
  }

  /** After a start of the server: the TV's episode goes on being prepared, or keeps the Hub to itself until it plays. */
  resume(): void {
    const play = this.offered;
    if (!play || this.#isStale(play)) return;
    if (play.status === 'preparing') return this.#hunt(play);
    this.#hub.hold(play.at + this.#store.state.settings.unstartedMs - this.#clock.now());
    void this.#subtitles.find(play, { url: play.url!, listed: play.listed ?? [] }, this.#closing.signal);
  }

  close(): void {
    this.#closing.abort();
    const hunting = this.#hunting;
    // What was being prepared stays so, and is prepared anew after the start.
    this.#hunting = null;
    hunting?.stop.abort();
  }

  // Whose turn it is

  /** Everything that may fill the screen at a moment, the best first. */
  #inTurn(moment: number, { owed = true } = {}): Choice[] {
    const { state } = this.#store;
    const net = state.safetyNet.map((showId): Choice => ({ showId, blockId: null, why: 'safety-net' }));
    const catchUp = [...(owed ? this.#catchUp() : []), ...this.#late()];
    const block = blockFor(state, moment);
    if (!block) return [...catchUp, ...net];
    const own: Choice = { showId: block.showId, blockId: block.id, why: 'block' };
    return [...catchUp, ...(this.#row(own)?.broken ? [...net, own] : [own, ...net])];
  }

  /** A Must-See block that was over before a long episode was: it is on now, late but not lost. */
  #late(): Choice[] {
    const { blocks, playback } = this.#store.state;
    const late = blocks.find(({ id }) => id === playback.late && !playback.shown.includes(id));
    if (!late) return [];
    const choice: Choice = { showId: late.showId, blockId: late.id, why: 'block' };
    return this.#row(choice)?.broken ? [] : [choice];
  }

  /** Looks for such a block when the TV asks what comes after an episode. */
  #wentBy(moment: number): void {
    const { blocks, playback } = this.#store.state;
    const last = playback.plays.findLast(({ before }) => before !== null);
    if (!last || moment - last.playsAt > LONGEST_MS) return;
    const [late] = blocks
      .filter((block) => block.mustSee && !playback.shown.includes(block.id) && endsAt(block) > last.playsAt && endsAt(block) <= moment)
      .sort((a, b) => startsAt(a) - startsAt(b));
    if (late && late.id !== playback.late) this.#store.note(({ playback }) => (playback.late = late.id));
  }

  #catchUp(): Choice[] {
    const { blocks, playback } = this.#store.state;
    const missed = blocks.find((block) => block.id === playback.owed && block.date === dateOf(this.#clock.now()));
    if (!missed) return [];
    const choice: Choice = { showId: missed.showId, blockId: missed.id, why: 'catch-up' };
    return this.#row(choice)?.broken ? [] : [choice];
  }

  /** Whose turn it is at a moment, as it stood when `asOf`. `null`: nobody's, or every one of them has to rest. */
  #turn(moment: number, { asOf = this.#clock.now(), owed = true } = {}): Choice | null {
    const { state } = this.#store;
    return this.#inTurn(moment, { owed }).find((turn) => !this.#isResting(turn, asOf) && nextEpisode(state, turn)) ?? null;
  }

  /** After 3 Fails in a row a turn rests for a while, so that a broken show does not keep the Hub busy without a pause. */
  #isResting(turn: Turn, asOf: number): boolean {
    const restedAt = this.#row(turn)?.restedAt ?? null;
    return restedAt !== null && asOf - restedAt < this.#store.state.settings.restMs;
  }

  #row(turn: Turn): Row | null {
    return this.#store.state.playback.rows.find((row) => isSameTurn(row, turn)) ?? null;
  }

  /**
   * The first time in a day the TV is turned on, it is owed what is over by the moment it plays. Before the day's first
   * block it is still night.
   */
  #woke(moment: number): void {
    const { blocks, playback } = this.#store.state;
    // Turned on anew, only the catch-up of the day counts.
    if (playback.late !== null) this.#store.note(({ playback }) => (playback.late = null));
    const now = this.#clock.now();
    const today = dateOf(now);
    const ofToday = blocks.filter((block) => block.date === today);
    if (playback.wokeOn === today || !ofToday.some((block) => startsAt(block) <= now)) return;
    const missed = ofToday
      .filter((block) => block.mustSee && endsAt(block) <= moment && !playback.shown.includes(block.id))
      .sort((a, b) => startsAt(a) - startsAt(b));
    this.#store.note(({ playback }) => {
      playback.wokeOn = today;
      playback.owed = missed[0]?.id ?? null;
    });
  }

  // What is prepared

  /** Chooses what plays at a moment, if anything. */
  #choose(moment: number): void {
    if (this.#hub.problem === 'no-link') return;
    const turn = this.#turn(moment);
    if (!turn) return;
    this.#titles.renew(turn.showId);
    const episode = nextEpisode(this.#store.state, turn);
    const show = this.#store.state.shows[turn.showId];
    if (!episode || !show) return;
    const now = this.#clock.now();
    const play: Play = {
      playId: randomUUID(),
      ...turn,
      show: show.name,
      ...episode,
      status: 'preparing',
      url: null,
      reason: null,
      at: now,
      chosenAt: now,
      playsAt: moment,
      wakes: 0,
      before: null,
    };
    this.#store.note(({ playback }) => (playback.plays = [...playback.plays, play].slice(-PLAYS_KEPT)));
  }

  /** Chooses and hunts at once, for a TV that waits already or will soon. */
  #prepare(moment: number): void {
    this.#choose(Math.max(moment, this.#clock.now()));
    const offered = this.offered;
    if (offered) this.#hunt(offered);
    else this.#hub.release();
  }

  /** For a TV that lets go of what it plays: what is prepared stays when it is right for now too. */
  #prepareNow(): void {
    const now = this.#clock.now();
    const offered = this.offered;
    if (offered && this.#fits(offered, now)) {
      this.#store.note(({ playback }) => update(playback, offered.playId, { chosenAt: now, playsAt: now }));
    } else {
      if (offered) this.#putAside('skipped');
      this.#prepare(now);
    }
  }

  /**
   * Whether a Play that is prepared would be chosen again: the schedule can have changed, or its show failed meanwhile.
   * It is judged for the moment it was chosen for, so that the clock alone never changes a choice, or for `moment`.
   */
  #fits(play: Play, moment: number | null = null): boolean {
    const turn = moment === null ? this.#turn(play.playsAt, { asOf: play.chosenAt }) : this.#turn(moment);
    return turn !== null && isSameTurn(turn, play);
  }

  #isStale(play: Play): boolean {
    // A state file of an older GramTV does not say when it was to play.
    const waited = this.#clock.now() - Math.max(play.at, play.playsAt ?? 0);
    return !this.#hunting && waited > this.#store.state.settings.unstartedMs;
  }

  #putAside(status: 'dropped' | 'skipped'): void {
    this.#hunting?.stop.abort();
    this.#hunting = null;
    const offered = this.offered;
    if (!offered) return;
    this.#store.note(({ playback }) => {
      // The TV never heard of one that was not ready.
      if (offered.status === 'preparing') playback.plays = playback.plays.filter((play) => play.playId !== offered.playId);
      else update(playback, offered.playId, { status, at: this.#clock.now() });
    });
  }

  /** The TV gets a Play that is ready when it was turned on. One it had before did not begin: maybe it made the app fall over. */
  #given(play: Play): void {
    if (play.wakes >= MOST_TRIES) this.#failed(play, 'The TV began anew each time it was to play this.');
    else this.#store.note(({ playback }) => update(playback, play.playId, { wakes: play.wakes + 1 }));
  }

  #hunt(play: Play): void {
    const stop = new AbortController();
    this.#hunting = { playId: play.playId, stop };
    const done = (hunt: Hunt) => {
      if (this.#hunting?.playId !== play.playId) return;
      this.#hunting = null;
      this.#found(play, hunt);
    };
    this.#hub
      .hunt(play, stop.signal)
      .then(async (hunt) => {
        if (hunt.got === 'video') {
          const headroom = play.playsAt - this.#store.state.settings.prewarmMs - this.#clock.now();
          await this.#subtitles.find(play, hunt, stop.signal, headroom);
        }
        done(hunt);
      })
      .catch((error: Error) => {
        console.error(this.#hub.redact(error.stack ?? error.message));
        // A Fail, so that it is not tried again and again without a pause.
        done({ got: 'fail', reason: 'GramTV stumbled over it. Its log says more.' });
      });
  }

  #found(play: Play, hunt: Hunt): void {
    if (hunt.got === 'video') {
      this.#noted = null;
      const ready = { status: 'ready', url: hunt.url, listed: hunt.listed, at: this.#clock.now() } as const;
      return this.#store.note(({ playback }) => update(playback, play.playId, ready));
    }
    const failed = hunt.got === 'fail' ? hunt.reason : null;
    const silenced = hunt.got === 'silent' && this.#silencesHub(play) ? 'Codename: Kaiju goes silent each time it is asked for this.' : null;
    const reason = failed ?? silenced;
    if (reason !== null) {
      this.#noted = null;
      this.#failed(play, reason);
      return this.#prepare(play.playsAt);
    }
    // The Hub is away, which says nothing about the episode. The TV asks again, and by then it can be another one's turn.
    const problem = this.#hub.problem;
    if (problem && problem !== 'no-link' && problem !== this.#noted) {
      this.#store.note(({ playback }) => this.#problem(playback, HUB_PROBLEMS[problem], null));
    }
    this.#noted = problem;
    this.drop();
  }

  // What became of it

  /** A Play had its turn: its show goes on with the next episode, and in the safety net another show is next. */
  #use(state: State, play: Play): void {
    pass(state, play, play, this.#clock.now());
    if (play.why !== 'safety-net' || !state.safetyNet.includes(play.showId)) return;
    state.safetyNet = [...state.safetyNet.filter((id) => id !== play.showId), play.showId];
  }

  #started(play: Play): void {
    if (play.status === 'started') return;
    const yesterday = addDays(dateOf(this.#clock.now()), -1);
    this.#store.note((state) => {
      const { blocks, playback } = state;
      this.#use(state, play);
      const show = state.shows[play.showId];
      if (show) show.seen[`${play.season}:${play.episode}`] = dateOf(this.#clock.now());
      playback.silent = null;
      update(playback, play.playId, { status: 'started', at: this.#clock.now(), before: takeRow(playback, play) });
      if (play.blockId !== null && playback.owed === play.blockId) playback.owed = null;
      if (play.blockId !== null) playback.shown.push(play.blockId);
      playback.shown = playback.shown.filter((id) => blocks.some((block) => block.id === id && block.date >= yesterday));
    });
  }

  #failed(play: Play, reason: string): void {
    const at = this.#clock.now();
    this.#store.note((state) => {
      const { playback, safetyNet } = state;
      if (play.status !== 'started') this.#use(state, play);
      playback.silent = null;
      update(playback, play.playId, { status: 'failed', reason, at });
      this.#owedAgain(playback, play);
      this.#problem(playback, reason, play);

      const row = takeRow(playback, play);
      const count = row.count + (play.before?.count ?? 0) + 1;
      const isFull = count >= MOST_TRIES;
      playback.rows.push({
        showId: play.showId,
        blockId: play.blockId,
        count: isFull ? 0 : count,
        broken: isFull || row.broken || (play.before?.broken ?? false),
        restedAt: isFull ? at : (row.restedAt ?? play.before?.restedAt ?? null),
      });
      playback.rows = playback.rows.slice(-ROWS_KEPT);
      if (!isFull || play.why !== 'block') return;
      const instead = safetyNet.length ? 'The safety net takes the rest of its block.' : 'The safety net is empty.';
      this.#problem(playback, `${play.show} failed ${MOST_TRIES} times in a row. ${instead}`, null);
    });
  }

  /** The TV could not play on because the Hub went away: no Fail. An episode that did not begin stays the next one. */
  #interrupted(play: Play, reason: string): void {
    this.#store.note(({ playback }) => {
      update(playback, play.playId, { status: 'failed', reason, at: this.#clock.now() });
      this.#owedAgain(playback, play);
      this.#problem(playback, `${sentence(reason)} Codename: Kaiju was away.`, play);
    });
    this.#noted = 'away';
  }

  /** A catch-up that broke off is made up for with the next episode, unless something else is prepared already. */
  #owedAgain(playback: PlaybackState, play: Play): void {
    if (play.why === 'catch-up' && play.status === 'started' && !this.offered) playback.owed = play.blockId;
  }

  /** Counts that the Hub, which was there a moment ago, went silent on an episode. `true` once that is the episode's fault. */
  #silencesHub({ showId, season, episode }: Play): boolean {
    const { silent } = this.#store.state.playback;
    const isSame = silent?.showId === showId && silent.season === season && silent.episode === episode;
    const count = (isSame ? silent.count : 0) + 1;
    this.#store.note(({ playback }) => (playback.silent = { showId, season, episode, count }));
    return count >= MOST_TRIES;
  }

  #problem(playback: PlaybackState, what: string, play: Play | null): void {
    const episode = play && { show: play.show, season: play.season, episode: play.episode };
    playback.problems = [...playback.problems, { at: this.#clock.now(), what: sentence(what), episode }].slice(-PROBLEMS_KEPT);
  }
}

/** Whether a Play can still get anywhere. */
function isOpen(play: Play | null): play is Play {
  return play !== null && !['ended', 'failed', 'skipped'].includes(play.status);
}

function update(playback: PlaybackState, playId: string, change: Partial<Play>): void {
  const play = playback.plays.find((play) => play.playId === playId);
  if (!play) return;
  Object.assign(play, change);
  if (play.status !== 'ready') delete play.listed;
}

function takeRow(playback: PlaybackState, turn: Turn): Row {
  const row = playback.rows.find((row) => isSameTurn(row, turn));
  playback.rows = playback.rows.filter((other) => other !== row);
  return { count: row?.count ?? 0, broken: row?.broken ?? false, restedAt: row?.restedAt ?? null };
}

function isSameTurn(a: Turn, b: Turn): boolean {
  return a.showId === b.showId && a.blockId === b.blockId;
}

/** `the picture stood still` as a sentence for the page. */
function sentence(text: string): string {
  const said = text || 'It did not play.';
  return said[0]!.toUpperCase() + said.slice(1) + (/[.!?…]$/.test(said) ? '' : '.');
}
