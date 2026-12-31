// Lock In: checks in the background that Codename: Kaiju has something to play for a schedule, one episode after the
// other. With a rest after each, as a check can cost searches at the indexers, and those refuse when they are asked too
// fast. What was not there can turn up later, so a show without anything is looked at again.
import { isDeepStrictEqual } from 'node:util';

import type { Clock } from './clock.ts';
import type { Checked, Hub, HubEpisode, HubProblem } from './hub.ts';
import { ahead, checkKey, endsAt, episodesOf, hasNothing } from './schedule.ts';
import type { Ahead, Block, Check } from './schedule.ts';
import type { State, Store } from './store.ts';

export interface LockInState {
  /** The blocks that were asked for the last time. Those without a lock are still to be done. */
  asked: string[];
  /** What the checks found, by episode. */
  checks: Record<string, Check>;
  /** The shows that had nothing to play, by show, for as long as a block of them is still to come. */
  looks: Record<string, Look>;
}

/** Such a show is looked at again and again, a few episodes each time. */
export interface Look {
  /** When the next one is. */
  at: number;
  /** What the newest one asks for, as the keys of `checks`. */
  asks: string[];
}

/** An episode with the name of its show. */
interface Asked extends HubEpisode {
  show: string;
}

export interface Progress {
  running: boolean;
  /**
   * Why it stands still for now: `slow` when nobody could tell about all that is left, `outdated` when the Hub has no
   * Survey yet. It goes on by itself.
   */
  standing: 'tv' | HubProblem | 'outdated' | 'slow' | null;
  /** The Survey is switched off in the Hub, so that each check presses play. */
  isFull: boolean;
  /** Episodes, of all blocks that were asked for. */
  checked: number;
  total: number;
  /** What it asks for right now, so that a long search for one show can be seen. */
  asks: Asked | null;
  /** What it asked for just before, and what came of it: `null` when it took too long to tell. */
  newest: (Asked & { found: boolean | null }) | null;
  /** How many it asked for since it began. This moves with every check, also when nothing was found. */
  tried: number;
  /** About how long it still takes, `null` when nothing shows that yet. */
  leftMs: number | null;
}

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
/** The episodes of one look at a show that had nothing. */
const LOOKS_AT = 10;
/** When an episode nobody could tell about is asked for again, unless the Hub says it. After that it waits twice as long each time. */
const LATER = 10 * 60_000;
/** The newest checks that say how long one takes. */
const TIMED = 9;

export class LockIn {
  readonly #store: Store;
  readonly #clock: Clock;
  readonly #hub: Hub;
  #working = false;
  #closed = false;
  #pause: NodeJS.Timeout | undefined;
  /** The episodes nobody could tell about, by their key: until when they wait, for how long, and whether the Hub said so. */
  readonly #slow = new Map<string, { until: number; wait: number; isNamed: boolean }>();
  /** How long the newest checks took, and how often the rest was that came after each. */
  #took: { ms: number; rests: number }[] = [];
  #asks: HubEpisode | null = null;
  #newest: (HubEpisode & { found: boolean | null }) | null = null;
  #tried = 0;

  constructor(store: Store, clock: Clock, hub: Hub) {
    this.#store = store;
    this.#clock = clock;
    this.#hub = hub;
  }

  /** Begins with these blocks, or takes them along when it is under way. */
  start(ids: string[]): void {
    const { running } = this.progress();
    if (!running) [this.#newest, this.#tried] = [null, 0];
    this.#store.change((state) => open(state, ids, running, this.#clock.now(), HOUR));
    // Asking before the time the Hub named would only cost searches.
    for (const [key, { isNamed }] of this.#slow) if (!isNamed) this.#slow.delete(key);
    this.goOn();
  }

  /** What is not locked yet stays open. */
  stop(): void {
    this.#store.change((state) => {
      const open = new Set(state.blocks.filter((block) => !block.lock).map((block) => block.id));
      state.lockIn.asked = state.lockIn.asked.filter((id) => !open.has(id));
    });
  }

  /** Works on what there is to do, now instead of after the pause. */
  goOn(): void {
    if (this.#working || this.#closed) return;
    clearTimeout(this.#pause);
    this.#working = true;
    void this.#step()
      .catch((error: Error) => {
        console.error(this.#hub.redact(error.stack ?? error.message));
        return this.#store.state.settings.retryMs;
      })
      .then((pause) => {
        this.#working = false;
        if (pause !== null && !this.#closed) this.#pause = setTimeout(() => this.goOn(), pause).unref();
      });
  }

  /** One check that somebody asked for. What it finds counts for Lock In too. */
  async check(episode: HubEpisode): Promise<Checked['got']> {
    const { got: available, againMs } = await this.#hub.available(episode);
    const key = checkKey(episode.showId, episode);
    const now = this.#clock.now();
    if (available === 'unknown') {
      const wait = (this.#slow.get(key)?.wait ?? LATER / 2) * (againMs === null ? 2 : 1);
      this.#slow.set(key, { until: now + (againMs ?? wait), wait, isNamed: againMs !== null });
    } else if (typeof available === 'boolean') {
      this.#slow.delete(key);
      this.#store.note((state) => record(state, episode, available, now));
    }
    return available;
  }

  progress(): Progress {
    const { state } = this.#store;
    const now = this.#clock.now();
    const plan = ahead(state, now);
    const progress: Progress = { running: false, standing: null, isFull: false, checked: 0, total: 0, asks: null, newest: null, tried: 0, leftMs: null };
    let isSlow = true;
    for (const block of state.blocks.filter(({ id }) => state.lockIn.asked.includes(id))) {
      const episodes = plan.get(block.id) ?? [];
      progress.total += block.lock?.episodes.length ?? episodes.length;
      progress.checked += block.lock?.episodes.length ?? episodes.filter(({ checked }) => checked).length;
      if (!isWaiting(state, block, now)) continue;
      progress.running = true;
      isSlow &&= episodes.every((episode) => episode.checked || this.#waits(block, episode, now));
    }
    if (progress.running) {
      const named = <T extends HubEpisode>(asked: T) => ({ ...asked, show: state.shows[asked.showId]?.name ?? asked.showId });
      progress.asks = this.#asks && named(this.#asks);
      progress.newest = this.#newest && named(this.#newest);
      progress.tried = this.#tried;
      progress.standing = this.#hub.busyForTv ? 'tv' : (this.#hub.problem ?? (this.#hub.survey === 'missing' ? 'outdated' : isSlow ? 'slow' : null));
      progress.isFull = this.#hub.survey === 'off';
      const count = this.#took.length;
      // The one in the middle, as a check that waited for the TV says nothing.
      const usual = this.#took.map(({ ms }) => ms).sort((a, b) => a - b)[Math.floor(count / 2)];
      const rests = this.#took.reduce((sum, { rests }) => sum + rests, 0) / count;
      if (usual !== undefined) progress.leftMs = (progress.total - progress.checked) * (usual + rests * state.settings.checkPauseMs);
    }
    return progress;
  }

  close(): void {
    this.#closed = true;
    clearTimeout(this.#pause);
  }

  /** One check. It gives the rest until the next one, `null` when all is done. */
  async #step(): Promise<number | null> {
    this.#lookAgain();
    const episode = this.#settle();
    if (episode) {
      const began = this.#clock.now();
      this.#asks = episode;
      const available = await this.check(episode).finally(() => (this.#asks = null));
      const { retryMs, checkPauseMs } = this.#store.state.settings;
      // The Hub is away or outdated, which says nothing about the episode.
      if (typeof available !== 'boolean' && available !== 'unknown') return Math.max(checkPauseMs, retryMs);
      this.#newest = { ...episode, found: available === 'unknown' ? null : available };
      this.#tried++;
      const rests = available === true ? 1 : 2;
      this.#took = [...this.#took, { ms: this.#clock.now() - began, rests }].slice(-TIMED);
      if (this.#settle()) return rests * checkPauseMs;
    }
    // What nobody could tell about, and a show that had nothing, have their next turn by the clock.
    const { state } = this.#store;
    const isOpen = state.blocks.some((block) => isWaiting(state, block, this.#clock.now()));
    return isOpen || Object.keys(state.lockIn.looks).length ? state.settings.retryMs : null;
  }

  /** Whether nobody could tell about an episode, so that it has to wait for its next turn. */
  #waits({ showId }: Block, episode: Ahead, now: number): boolean {
    return (this.#slow.get(checkKey(showId, episode))?.until ?? 0) > now;
  }

  /** Opens the flagged blocks whose show has its next look now. The one after that is a day later. */
  #lookAgain(): void {
    const { state } = this.#store;
    const now = this.#clock.now();
    const due = flagged(state, now).filter(({ showId }) => (state.lockIn.looks[showId]?.at ?? Infinity) <= now);
    if (!due.length) return;
    const { running } = this.progress();
    this.#store.note((state) => open(state, due.map(({ id }) => id), running, now, DAY));
  }

  /** Locks every block whose episodes are all checked, and gives the episode that is to be checked next. */
  #settle(): HubEpisode | null {
    const { state } = this.#store;
    const now = this.#clock.now();
    const done: Block[] = [];
    /** One for each show, those with the soonest block first. */
    const candidates: HubEpisode[] = [];
    /** The shows with an episode to ask for. What comes after it in its show hangs on the answer. */
    const asking = new Set<string>();
    /** Those, and the ones with an episode nobody could tell about: their later blocks can be checked, but not locked. */
    const undecided = new Set<string>();
    for (const [id, episodes] of ahead(state, now)) {
      const block = state.blocks.find((block) => block.id === id)!;
      if (!isWaiting(state, block, now) || asking.has(block.showId)) continue;
      const missing = episodes.filter(({ checked }) => !checked);
      if (missing.length) {
        undecided.add(block.showId);
        const unknown = missing.find((episode) => !this.#waits(block, episode, now));
        if (!unknown) continue;
        asking.add(block.showId);
        candidates.push({ showId: block.showId, season: unknown.season, episode: unknown.episode });
      }
      if (undecided.has(block.showId)) continue;
      const planned = episodes.map(({ checked: _, ...episode }) => ({ ...episode, used: false }));
      done.push({ ...block, lock: { episodes: planned, nothing: !episodes.length && hasNothing(state, block.showId) } });
    }
    if (done.length) {
      this.#store.note((state) => {
        state.blocks = state.blocks.map((block) => done.find(({ id }) => id === block.id) ?? block);
      });
    }
    this.#planLooks(now);
    // The more a show has had nothing, the further it goes behind the others: a long search holds nobody up.
    const luck = new Map(candidates.map(({ showId }) => [showId, emptyInARow(state, showId)]));
    return candidates.sort((a, b) => luck.get(a.showId)! - luck.get(b.showId)!)[0] ?? null;
  }

  /** A show that was just flagged has its first look in an hour, and one without a block to come has none any more. */
  #planLooks(now: number): void {
    const { state } = this.#store;
    const old = state.lockIn.looks;
    const looks: Record<string, Look> = {};
    for (const { showId } of flagged(state, now)) looks[showId] = old[showId] ?? { at: now + HOUR, asks: [] };
    for (const block of state.blocks) {
      const look = old[block.showId];
      if (look && isWaiting(state, block, now)) looks[block.showId] = look;
    }
    if (!isDeepStrictEqual(looks, old)) this.#store.note((state) => (state.lockIn.looks = looks));
  }
}

/** How many answers about a show were empty since the last one that was not. */
function emptyInARow({ lockIn }: State, showId: string): number {
  const checks = Object.entries(lockIn.checks).filter(([key]) => key.startsWith(`${showId}:`));
  const lucky = Math.max(0, ...checks.map(([, { available, at }]) => (available ? at : 0)));
  return checks.filter(([, { available, at }]) => !available && at >= lucky).length;
}

/** The blocks to come whose show had nothing at all. */
function flagged(state: State, now: number): Block[] {
  return state.blocks.filter((block) => block.lock?.nothing && endsAt(block) > now);
}

/** Puts blocks on the list of what is to be done. A show that had nothing has a look now, and its next one after `wait`. */
function open(state: State, ids: string[], isRunning: boolean, now: number, wait: number): void {
  const { lockIn } = state;
  lockIn.asked = [...new Set([...(isRunning ? lockIn.asked : []), ...ids])];
  const shows = new Set<string>();
  for (const block of state.blocks.filter(({ id }) => ids.includes(id))) {
    delete block.lock;
    shows.add(block.showId);
  }
  for (const showId of shows) {
    if (!lockIn.looks[showId]) continue;
    delete lockIn.looks[showId];
    const keys = longestNotAsked(state, showId);
    // Something can have turned up since, for another block.
    if (keys.some((key) => lockIn.checks[key]?.available)) continue;
    const asks = keys.slice(0, LOOKS_AT);
    for (const key of asks) delete lockIn.checks[key];
    lockIn.looks[showId] = { at: now + wait, asks };
  }
}

/** The episodes of a show, first those that were passed over, then those whose answer is the oldest. */
function longestNotAsked(state: State, showId: string): string[] {
  const { lockIn } = state;
  const keys = episodesOf(state, showId).map((episode) => checkKey(showId, episode));
  return keys.sort((a, b) => (lockIn.checks[a]?.at ?? 0) - (lockIn.checks[b]?.at ?? 0));
}

/** Whether Lock In still has to do a block. */
export function isWaiting(state: State, block: Block, now: number): boolean {
  return !block.lock && state.lockIn.asked.includes(block.id) && endsAt(block) > now;
}

function record({ lockIn }: State, episode: HubEpisode, available: boolean, now: number): void {
  if (available) delete lockIn.looks[episode.showId];
  lockIn.checks[checkKey(episode.showId, episode)] = { available, at: now };
}
