// Lock In: checks in the background that Codename: Kaiju has something to play for a schedule. Slowly, as each check
// costs searches at the indexers, and those count them by the day.
import { dateOf } from './clock.ts';
import type { Clock } from './clock.ts';
import type { Hub, HubEpisode, HubProblem } from './hub.ts';
import { ahead, CHECK_LASTS, checkKey, endsAt, hasNothing } from './schedule.ts';
import type { Block, Check } from './schedule.ts';
import type { State, Store } from './store.ts';

export interface LockInState {
  /** The blocks that were asked for the last time. Those without a lock are still to be done. */
  asked: string[];
  /** What the checks found, by episode. */
  checks: Record<string, Check>;
  /** How many checks there were on the last date with any. */
  spent: { date: string; count: number };
}

export interface Progress {
  running: boolean;
  /** Why it stands still for now. It goes on by itself. */
  standing: 'limit' | 'tv' | HubProblem | null;
  /** Episodes, of all blocks that were asked for. */
  checked: number;
  total: number;
  /** Checks of today. */
  today: number;
}

export class LockIn {
  readonly #store: Store;
  readonly #clock: Clock;
  readonly #hub: Hub;
  #working = false;
  #closed = false;
  #pause: NodeJS.Timeout | undefined;

  constructor(store: Store, clock: Clock, hub: Hub) {
    this.#store = store;
    this.#clock = clock;
    this.#hub = hub;
  }

  /** Begins with these blocks, or takes them along when it is under way. */
  start(ids: string[]): void {
    const { running } = this.progress();
    this.#store.change((state) => {
      state.lockIn.asked = [...new Set([...(running ? state.lockIn.asked : []), ...ids])];
      for (const block of state.blocks) if (ids.includes(block.id)) delete block.lock;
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
    if (typeof available === 'boolean') this.#store.note((state) => record(state, episode, available, this.#clock.now()));
    return available;
  }

  progress(): Progress {
    const { state } = this.#store;
    const now = this.#clock.now();
    const plan = ahead(state, now);
    const progress: Progress = { running: false, standing: null, checked: 0, total: 0, today: this.#today() };
    for (const block of state.blocks.filter(({ id }) => state.lockIn.asked.includes(id))) {
      const episodes = plan.get(block.id) ?? [];
      progress.total += block.lock?.episodes.length ?? episodes.length;
      progress.checked += block.lock?.episodes.length ?? episodes.filter(({ checked }) => checked).length;
      progress.running ||= isWaiting(state, block, now);
    }
    if (progress.running) {
      if (progress.today >= state.settings.checksPerDay) progress.standing = 'limit';
      else progress.standing = this.#hub.busyForTv ? 'tv' : this.#hub.problem;
    }
    return progress;
  }

  close(): void {
    this.#closed = true;
    clearTimeout(this.#pause);
  }

  /** One check. It gives the pause until the next one, `null` when all is done. */
  async #step(): Promise<number | null> {
    const episode = this.#settle();
    const { checksPerDay, retryMs, checkPauseMs } = this.#store.state.settings;
    if (!episode) return null;
    if (this.#today() >= checksPerDay) return retryMs;
    const available = await this.check(episode);
    // The Hub is away, which says nothing about the episode.
    if (typeof available !== 'boolean') return Math.max(checkPauseMs, retryMs);
    return this.#settle() && checkPauseMs;
  }

  /** Locks every block whose episodes are all checked, up to the first one that needs a check: that episode it gives. */
  #settle(): HubEpisode | null {
    const { state } = this.#store;
    const now = this.#clock.now();
    const done: Block[] = [];
    let missing: HubEpisode | null = null;
    for (const [id, episodes] of ahead(state, now)) {
      const block = state.blocks.find((block) => block.id === id)!;
      if (!isWaiting(state, block, now)) continue;
      const unknown = episodes.find(({ checked }) => !checked);
      if (unknown) {
        missing = { showId: block.showId, season: unknown.season, episode: unknown.episode };
        break;
      }
      const planned = episodes.map(({ season, episode, title }) => ({ season, episode, title, used: false }));
      done.push({ ...block, lock: { episodes: planned, nothing: hasNothing(state, block.showId, now) } });
    }
    if (done.length) {
      this.#store.note((state) => {
        state.blocks = state.blocks.map((block) => done.find(({ id }) => id === block.id) ?? block);
      });
    }
    return missing;
  }

  #today(): number {
    const { date, count } = this.#store.state.lockIn.spent;
    return date === dateOf(this.#clock.now()) ? count : 0;
  }
}

/** Whether Lock In still has to do a block. */
export function isWaiting(state: State, block: Block, now: number): boolean {
  return !block.lock && state.lockIn.asked.includes(block.id) && endsAt(block) > now;
}

function record({ lockIn }: State, episode: HubEpisode, available: boolean, now: number): void {
  const kept = Object.entries(lockIn.checks).filter(([, check]) => now - check.at < CHECK_LASTS);
  lockIn.checks = { ...Object.fromEntries(kept), [checkKey(episode.showId, episode)]: { available, at: now } };
  const date = dateOf(now);
  lockIn.spent = { date, count: lockIn.spent.date === date ? lockIn.spent.count + 1 : 1 };
}
