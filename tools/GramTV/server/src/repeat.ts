// "Repeat every week": the weeks to come fill themselves with the same blocks, some weeks ahead.
import { randomUUID } from 'node:crypto';

import { addDays, dateOf, daysBetween, mondayOf } from './clock.ts';
import type { Clock } from './clock.ts';
import type { LockIn } from './lockin.ts';
import { endsAt, overlap, startsAt } from './schedule.ts';
import type { Block } from './schedule.ts';
import type { State, Store } from './store.ts';

/** A block of the week that repeats. `day` counts from its Monday, 0 to 7: what begins after midnight on Sunday has 7. */
export type WeekBlock = Pick<Block, 'showId' | 'start' | 'end' | 'mustSee'> & { day: number };

export interface Repeated {
  week: WeekBlock[];
  /** The Monday of the last week that was filled. */
  until: string;
}

/** What was taken off and put on. */
export interface Changed {
  took: Block[];
  put: Block[];
}

const WEEKS_AHEAD = 4;
const LOOK_MS = 60_000;

export class Repeat {
  readonly #store: Store;
  readonly #clock: Clock;
  readonly #lockIn: LockIn;
  #timer: NodeJS.Timeout | undefined;

  constructor(store: Store, clock: Clock, lockIn: LockIn) {
    this.#store = store;
    this.#clock = clock;
    this.#lockIn = lockIn;
  }

  /** Fills what is missing now, and from then on with every new week. */
  begin(): void {
    this.#look();
    this.#timer = setInterval(() => this.#look(), LOOK_MS).unref();
  }

  close(): void {
    clearInterval(this.#timer);
  }

  #look(): void {
    const { repeat } = this.#store.state;
    const now = this.#clock.now();
    if (!repeat || repeat.until >= lastMonday(now)) return;
    const put = this.#store.note((state) => fill(state, now));
    this.lock(put);
  }

  /** Turns it on with the blocks of a week, and fills the weeks after it. */
  start(monday: string, week: WeekBlock[]): Changed {
    const now = this.#clock.now();
    const put = this.#store.change((state) => {
      state.repeat = { week, until: monday };
      return fill(state, now);
    });
    // The week it began with is locked in too.
    this.lock([...this.#store.state.blocks.filter(({ date }) => mondayOf(date) === monday), ...put]);
    return { took: [], put };
  }

  stop(): void {
    this.#store.change((state) => (state.repeat = null));
  }

  /** Makes a change of one week count in all the weeks after it. A show that a later week has for itself stays there. */
  onward({ took, put }: Changed): Changed {
    const now = this.#clock.now();
    const monday = mondayOf([...took, ...put].map(({ date }) => date).sort()[0]!);
    const old = took.map((block) => inWeek(block, monday));
    const fresh = put.map((block) => inWeek(block, monday));
    const changed = this.#store.change((state) => {
      const repeat = state.repeat!;
      const usual = repeat.week;
      const isNew = (block: WeekBlock) => fresh.some((other) => overlap(onDate(block, monday), onDate(other, monday)));
      repeat.week = [...usual.filter((block) => !old.some((other) => isSame(block, other)) && !isNew(block)), ...fresh];

      const gone: Block[] = [];
      const added: Block[] = [];
      for (let week = addDays(monday, 7); week <= repeat.until; week = addDays(week, 7)) {
        const goes = [...old, ...usual.filter(isNew)].map((block) => onDate(block, week));
        const off = state.blocks.filter((block) => goes.some((other) => block.date === other.date && isSame(block, other)));
        state.blocks = state.blocks.filter((block) => !off.includes(block));
        gone.push(...off);
        added.push(...putFree(state, fresh, week, now));
      }
      return { took: gone, put: added };
    });
    this.lock([...put, ...changed.put]);
    return changed;
  }

  lock(blocks: Block[]): void {
    const now = this.#clock.now();
    const open = blocks.filter((block) => endsAt(block) > now && !block.lock);
    if (open.length) this.#lockIn.start(open.map(({ id }) => id));
  }
}

/** The blocks of a week as those that repeat. */
export function weekOf(state: State, monday: string): WeekBlock[] {
  return state.blocks.filter(({ date }) => mondayOf(date) === monday).map((block) => inWeek(block, monday));
}

const lastMonday = (now: number) => addDays(mondayOf(dateOf(now)), WEEKS_AHEAD * 7);

/** Fills the weeks after the last one that was, up to some weeks ahead. */
function fill(state: State, now: number): Block[] {
  const repeat = state.repeat!;
  const put: Block[] = [];
  const last = lastMonday(now);
  // After a long time off, the weeks that are over are left out.
  const thisWeek = mondayOf(dateOf(now));
  let week = addDays(repeat.until, 7);
  if (week < thisWeek) week = thisWeek;
  for (; week <= last; week = addDays(week, 7)) {
    put.push(...putFree(state, repeat.week, week, now));
    repeat.until = week;
  }
  return put;
}

/** Puts blocks on a week where nothing is in their way, and only at a time that is still to come. */
function putFree(state: State, week: WeekBlock[], monday: string, now: number): Block[] {
  const put: Block[] = [];
  for (const block of week.map((own) => onDate(own, monday))) {
    if (endsAt(block) <= now || endsAt(block) <= startsAt(block) || state.blocks.some((other) => overlap(other, block))) continue;
    state.blocks.push(block);
    put.push(block);
  }
  return put;
}

function inWeek({ showId, date, start, end, mustSee }: Block, monday: string): WeekBlock {
  return { day: daysBetween(monday, date), showId, start, end, mustSee };
}

function onDate({ day, showId, start, end, mustSee }: WeekBlock, monday: string): Block {
  return { id: randomUUID(), showId, date: addDays(monday, day), start, end, mustSee };
}

type Same = Pick<Block, 'showId' | 'start' | 'end'> & { day?: number };

function isSame(a: Same, b: Same): boolean {
  return a.showId === b.showId && a.start === b.start && a.end === b.end && a.day === b.day;
}
