// Lock In: checks in the background that Codename: Kaiju has something to play for a schedule. Slowly, as each check
// costs searches at the indexers, and those refuse when they are asked too fast. The Hub then says that there is nothing,
// so that answer is never believed for long.
import { isDeepStrictEqual } from 'node:util';

import type { Clock } from './clock.ts';
import type { Hub, HubEpisode, HubProblem } from './hub.ts';
import { ahead, checkKey, endsAt, hasNothing, isFresh } from './schedule.ts';
import type { Block, Check } from './schedule.ts';
import type { State, Store } from './store.ts';

export interface LockInState {
  /** The blocks that were asked for the last time. Those without a lock are still to be done. */
  asked: string[];
  /** What the checks found, by episode. */
  checks: Record<string, Check>;
  /** When a show that had nothing at all is looked at again, for as long as a block of it is still to come. */
  again: Record<string, number>;
}

export interface Progress {
  running: boolean;
  /** Why it stands still for now. It goes on by itself. */
  standing: 'tv' | HubProblem | null;
  /** Episodes, of all blocks that were asked for. */
  checked: number;
  total: number;
  /** About how long it still takes, `null` when nothing shows that yet. */
  leftMs: number | null;
}

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
/** After so many empty answers in a row the other shows go first. */
const MOST_EMPTY = 10;
/** The newest checks that say how long one takes. */
const TIMED = 9;

export class LockIn {
  readonly #store: Store;
  readonly #clock: Clock;
  readonly #hub: Hub;
  #working = false;
  #closed = false;
  #pause: NodeJS.Timeout | undefined;
  /** The empty answers in a row, by show. */
  readonly #empty = new Map<string, number>();
  /** How long the newest checks took. */
  #took: number[] = [];

  constructor(store: Store, clock: Clock, hub: Hub) {
    this.#store = store;
    this.#clock = clock;
    this.#hub = hub;
  }

  /** Begins with these blocks, or takes them along when it is under way. */
  start(ids: string[]): void {
    const { running } = this.progress();
    this.#store.change((state) => {
      for (const showId of open(state, ids, running)) delete state.lockIn.again[showId];
    });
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
  async check(episode: HubEpisode): Promise<boolean | HubProblem> {
    const available = await this.#hub.available(episode);
    if (typeof available === 'boolean') {
      this.#empty.set(episode.showId, available ? 0 : (this.#empty.get(episode.showId) ?? 0) + 1);
      this.#store.note((state) => record(state, episode, available, this.#clock.now()));
    }
    return available;
  }

  progress(): Progress {
    const { state } = this.#store;
    const now = this.#clock.now();
    const plan = ahead(state, now);
    const progress: Progress = { running: false, standing: null, checked: 0, total: 0, leftMs: null };
    for (const block of state.blocks.filter(({ id }) => state.lockIn.asked.includes(id))) {
      const episodes = plan.get(block.id) ?? [];
      progress.total += block.lock?.episodes.length ?? episodes.length;
      progress.checked += block.lock?.episodes.length ?? episodes.filter(({ checked }) => checked).length;
      progress.running ||= isWaiting(state, block, now);
    }
    if (progress.running) {
      progress.standing = this.#hub.busyForTv ? 'tv' : this.#hub.problem;
      // The one in the middle, as a check that waited for the TV says nothing.
      const usual = this.#took.toSorted((a, b) => a - b)[Math.floor(this.#took.length / 2)];
      if (usual !== undefined) progress.leftMs = (progress.total - progress.checked) * (usual + state.settings.checkPauseMs);
    }
    return progress;
  }

  close(): void {
    this.#closed = true;
    clearTimeout(this.#pause);
  }

  /** One check. It gives the pause until the next one, `null` when all is done. */
  async #step(): Promise<number | null> {
    this.#lookAgain();
    const episode = this.#settle();
    const { retryMs, checkPauseMs } = this.#store.state.settings;
    if (episode) {
      const began = this.#clock.now();
      const available = await this.check(episode);
      // The Hub is away, which says nothing about the episode.
      if (typeof available !== 'boolean') return Math.max(checkPauseMs, retryMs);
      this.#took = [...this.#took, this.#clock.now() - began].slice(-TIMED);
      if (this.#settle()) return checkPauseMs;
    }
    // A show that had nothing has its next look by the clock.
    return Object.keys(this.#store.state.lockIn.again).length ? retryMs : null;
  }

  /** Opens the flagged blocks whose show has its next look now. The one after that is a day later. */
  #lookAgain(): void {
    const { state } = this.#store;
    const now = this.#clock.now();
    const due = flagged(state, now).filter(({ showId }) => (state.lockIn.again[showId] ?? Infinity) <= now);
    if (!due.length) return;
    const { running } = this.progress();
    this.#store.note((state) => {
      for (const showId of open(state, due.map(({ id }) => id), running)) state.lockIn.again[showId] = now + DAY;
    });
  }

  /** Locks every block whose episodes are all checked, and gives the episode that is to be checked next. */
  #settle(): HubEpisode | null {
    const { state } = this.#store;
    const now = this.#clock.now();
    const done: Block[] = [];
    /** The first one of each show, the soonest show first. What comes after it in its show hangs on its answer. */
    const missing = new Map<string, HubEpisode>();
    for (const [id, episodes] of ahead(state, now)) {
      const block = state.blocks.find((block) => block.id === id)!;
      if (!isWaiting(state, block, now) || missing.has(block.showId)) continue;
      const unknown = episodes.find(({ checked }) => !checked);
      if (unknown) {
        missing.set(block.showId, { showId: block.showId, season: unknown.season, episode: unknown.episode });
        continue;
      }
      const planned = episodes.map(({ season, episode, title }) => ({ season, episode, title, used: false }));
      done.push({ ...block, lock: { episodes: planned, nothing: hasNothing(state, block.showId, now) } });
    }
    if (done.length) {
      this.#store.note((state) => {
        state.blocks = state.blocks.map((block) => done.find(({ id }) => id === block.id) ?? block);
      });
    }
    this.#planLooks(now);
    const turns = ({ showId }: HubEpisode) => Math.floor((this.#empty.get(showId) ?? 0) / MOST_EMPTY);
    return [...missing.values()].sort((a, b) => turns(a) - turns(b))[0] ?? null;
  }

  /** A show that was just flagged has its first look in an hour, and one without a block to come has none any more. */
  #planLooks(now: number): void {
    const { state } = this.#store;
    const old = state.lockIn.again;
    const again: Record<string, number> = {};
    for (const { showId } of flagged(state, now)) again[showId] = old[showId] ?? now + HOUR;
    for (const block of state.blocks) {
      const at = old[block.showId];
      if (at !== undefined && isWaiting(state, block, now)) again[block.showId] = at;
    }
    if (!isDeepStrictEqual(again, old)) this.#store.note((state) => (state.lockIn.again = again));
  }
}

/** The blocks to come whose show had nothing at all. */
function flagged(state: State, now: number): Block[] {
  return state.blocks.filter((block) => block.lock?.nothing && endsAt(block) > now);
}

/** Puts blocks on the list of what is to be done. Gives the shows that had nothing: they are asked for anew. */
function open(state: State, ids: string[], isRunning: boolean): Set<string> {
  const { lockIn } = state;
  const nothing = new Set<string>();
  lockIn.asked = [...new Set([...(isRunning ? lockIn.asked : []), ...ids])];
  for (const block of state.blocks.filter(({ id }) => ids.includes(id))) {
    if (block.lock?.nothing) nothing.add(block.showId);
    delete block.lock;
  }
  const kept = Object.entries(lockIn.checks).filter(([key, { available }]) => available || !nothing.has(key.split(':')[0]!));
  lockIn.checks = Object.fromEntries(kept);
  return nothing;
}

/** Whether Lock In still has to do a block. */
export function isWaiting(state: State, block: Block, now: number): boolean {
  return !block.lock && state.lockIn.asked.includes(block.id) && endsAt(block) > now;
}

function record({ lockIn }: State, episode: HubEpisode, available: boolean, now: number): void {
  const kept = Object.entries(lockIn.checks).filter(([, check]) => isFresh(check, now));
  lockIn.checks = { ...Object.fromEntries(kept), [checkKey(episode.showId, episode)]: { available, at: now } };
}
