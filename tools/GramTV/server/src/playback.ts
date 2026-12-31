// What the TV plays now, and why.
import { randomUUID } from 'node:crypto';

import type { Clock } from './clock.ts';
import type { Hub, Hunt } from './hub.ts';
import { blockAt, nextEpisode, pass } from './schedule.ts';
import type { Turn } from './schedule.ts';
import type { Store } from './store.ts';
import type { KeptSubtitle, Subtitles } from './subtitles.ts';
import type { Episode, Titles } from './titles.ts';

/** One showing of one episode on the TV. */
export interface Play extends Turn, Episode {
  playId: string;
  /** The Play it follows, as the TV asked. */
  after: string | null;
  show: string;
  /**
   * Preparing, ready and started follow each other. `ended` and `failed` are its end, and `dropped` when the TV never
   * started it and it is not offered any more.
   */
  status: 'preparing' | 'ready' | 'started' | 'ended' | 'failed' | 'dropped';
  /** Where the TV finds the video, once ready. It holds the install link's key. */
  url: string | null;
  /** For a video that has none itself. */
  subtitle: KeptSubtitle | null;
  /** Why it failed, in plain words. */
  reason: string | null;
  /** When its status last changed. */
  at: number;
}

export interface PlaybackState {
  /** The newest Plays, oldest first. */
  plays: Play[];
  /** The Fails in a row of one turn, and when the last one was. */
  fails: (Turn & { count: number; at: number }) | null;
}

export type Next = { state: 'ready'; play: Play } | { state: 'preparing'; show: string } | { state: 'waiting' };

export type TvEvent = 'started' | 'ended' | 'failed';

const PLAYS_KEPT = 20;
const MOST_FAILS = 3;

export class Playback {
  readonly #store: Store;
  readonly #clock: Clock;
  readonly #hub: Hub;
  readonly #titles: Titles;
  readonly #subtitles: Subtitles;
  /** The hunt that is under way for the Play that is being prepared. */
  #hunting: { playId: string; stop: AbortController } | null = null;

  constructor(store: Store, clock: Clock, hub: Hub, titles: Titles, subtitles: Subtitles) {
    this.#store = store;
    this.#clock = clock;
    this.#hub = hub;
    this.#titles = titles;
    this.#subtitles = subtitles;
  }

  /** What to play once the Play `after` is over, or now. It answers at once and prepares in the background. */
  next(after: string | null): Next {
    // Asking for what comes after a Play means that it had its turn, even when the TV's word of it got lost.
    if (after !== null && this.#offered()?.playId === after) this.event(after, 'started', '');

    const stale = this.#clock.now() - this.#store.state.settings.unstartedMs;
    const offered = this.#offered();
    if (offered && !this.#hunting && offered.at < stale) this.drop();
    if (!this.#offered()) this.#offer(after);

    const play = this.#offered();
    if (play?.status === 'ready') return { state: 'ready', play };
    if (play && !this.#hunting) this.#hunt(play);
    return play && !this.#hub.problem ? { state: 'preparing', show: play.show } : { state: 'waiting' };
  }

  /** What the TV says about a Play. Told twice it counts once, and one that is not known counts for nothing. */
  event(playId: string, event: TvEvent, reason: string): void {
    const play = this.#store.state.playback.plays.find((play) => play.playId === playId);
    if (!play || play.status === event || play.status === 'ended' || play.status === 'failed') return;
    this.#record(play, event, reason);
    // While the next one is prepared already, the Hub works for that one.
    if (!this.#offered()) this.#hub.release();
  }

  /** The Play that is prepared but did not start is not offered any more; its episode stays the next one of its show. */
  drop(): void {
    this.#hunting?.stop.abort();
    this.#hunting = null;
    const offered = this.#offered();
    if (offered) {
      this.#store.note(({ playback }) => {
        // The TV never heard of one that was not ready.
        if (offered.status === 'preparing') playback.plays = playback.plays.filter((play) => play.playId !== offered.playId);
        else update(playback, offered.playId, { status: 'dropped', at: this.#clock.now() });
      });
    }
    this.#hub.release();
  }

  close(): void {
    this.#hunting?.stop.abort();
  }

  /** The Play the TV gets for its question until it started, failed or was dropped. */
  #offered(): Play | null {
    return this.#store.state.playback.plays.find((play) => play.status === 'preparing' || play.status === 'ready') ?? null;
  }

  /** Decides what comes next, if anything. */
  #offer(after: string | null): void {
    if (this.#hub.problem === 'no-link') return;
    const { plays } = this.#store.state.playback;
    // Asked before the end of what plays: what counts is the time when that is over.
    const early = plays.some((play) => play.playId === after && play.status === 'started');
    const moment = this.#clock.now() + (early ? this.#store.state.settings.prewarmMs : 0);
    const turn = this.#turn(moment);
    if (!turn) return;
    this.#titles.renew(turn.showId);
    const episode = nextEpisode(this.#store.state, turn);
    const show = this.#store.state.shows[turn.showId];
    if (!episode || !show) return;
    const play: Play = {
      playId: randomUUID(),
      after,
      ...turn,
      show: show.name,
      ...episode,
      status: 'preparing',
      url: null,
      subtitle: null,
      reason: null,
      at: this.#clock.now(),
    };
    this.#store.note((state) => (state.playback.plays = [...state.playback.plays, play].slice(-PLAYS_KEPT)));
  }

  /** Whose turn it is at a moment. `null`: nobody's. */
  #turn(moment: number): Turn | null {
    const block = blockAt(this.#store.state, moment);
    if (!block) return null;
    const turn = { showId: block.showId, blockId: block.id };
    return this.#resting(turn) ? null : turn;
  }

  /** After 3 Fails in a row a turn rests for a while, so that a broken show does not keep the Hub busy without a pause. */
  #resting(turn: Turn): boolean {
    const { playback, settings } = this.#store.state;
    const fails = playback.fails;
    return (
      isSameTurn(fails, turn) && fails.count % MOST_FAILS === 0 && this.#clock.now() - fails.at < settings.restMs
    );
  }

  #hunt(play: Play): void {
    const stop = new AbortController();
    this.#hunting = { playId: play.playId, stop };
    void this.#hub.hunt(play, stop.signal).then(async (hunt) => {
      const subtitle = hunt.got === 'video' ? await this.#subtitles.find(play, hunt, stop.signal) : null;
      if (this.#hunting?.playId !== play.playId) return;
      this.#hunting = null;
      this.#found(play, hunt, subtitle);
    });
  }

  #found(play: Play, hunt: Hunt, subtitle: KeptSubtitle | null): void {
    if (hunt.got === 'video') {
      const ready = { status: 'ready', url: hunt.url, subtitle, at: this.#clock.now() } as const;
      this.#store.note((state) => update(state.playback, play.playId, ready));
    } else if (hunt.got === 'fail') {
      this.#record(play, 'failed', hunt.reason);
      // The TV waits already, so the next one follows at once.
      this.#offer(play.after);
      const next = this.#offered();
      if (next) this.#hunt(next);
      else this.#hub.release();
    } else {
      // The Hub is away, which says nothing about the episode. The TV asks again, and by then it can be another one's turn.
      this.drop();
    }
  }

  #record(play: Play, event: TvEvent, reason: string): void {
    const { showId, blockId, playId } = play;
    const at = this.#clock.now();
    this.#store.note((state) => {
      const { playback } = state;
      if (play.status !== 'started') pass(state, play, play);
      update(playback, playId, { status: event, reason: event === 'failed' ? reason : null, at });
      if (event === 'ended') playback.fails = null;
      if (event === 'failed') {
        const before = isSameTurn(playback.fails, play) ? playback.fails.count : 0;
        playback.fails = { showId, blockId, count: before + 1, at };
      }
    });
  }
}

function update(playback: PlaybackState, playId: string, change: Partial<Play>): void {
  Object.assign(playback.plays.find((play) => play.playId === playId) ?? {}, change);
}

function isSameTurn<T extends Turn>(a: T | null, b: Turn): a is T {
  return a !== null && a.showId === b.showId && a.blockId === b.blockId;
}
