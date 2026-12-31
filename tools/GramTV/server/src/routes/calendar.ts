// What the page asks and changes about shows and the schedule.
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import type { Parts } from '../app.ts';
import { textOf } from '../ask.ts';
import { addDays, dateOf, isDate, isTime, mondayOf, timeOf } from '../clock.ts';
import { Refusal } from '../http.ts';
import type { Routes } from '../http.ts';
import { isWaiting } from '../lockin.ts';
import { weekOf } from '../repeat.ts';
import type { Changed, WeekBlock } from '../repeat.ts';
import { ahead, blocksBetween, copy, endsAt, minutesOf, nextEpisode, overlap, startsAt } from '../schedule.ts';
import type { Block } from '../schedule.ts';
import type { State } from '../store.ts';
import { isCount, isShowId, TitlesAway } from '../titles.ts';
import type { Show, Titles } from '../titles.ts';
import { MOST_PAUSE } from './lockin.ts';

const GONE = 'That block is not on the schedule any more.';

const MOST_COPIES = 60;
const MOST_BLOCKS = 5_000;
/** More than a week that is full of half hours. */
const MOST_AT_ONCE = 340;
const MOST_CHANGES = 50;

export function calendarRoutes({ store, clock, hub, titles, lockIn, repeat }: Parts): Routes {
  /** The newest changes, which can be taken back one by one, each with what repeated every week before it. */
  const changes: (Changed & { undo: string; repeated: State['repeat'] })[] = [];

  /** Remembers a change, and gives what `POST /api/undo` takes it back with. */
  function canUndo(took: Block[], put: Block[], repeated = store.state.repeat): string {
    const undo = randomUUID();
    changes.push({ undo, took, put, repeated });
    if (changes.length > MOST_CHANGES) changes.shift();
    return undo;
  }

  /**
   * Takes blocks off and puts others on, all of it or nothing. One in `put` with the `id` of a block that is there
   * takes its place, and when nothing about it is new it keeps what Lock In found.
   */
  async function change(put: unknown, remove: unknown) {
    if (!Array.isArray(put) || !Array.isArray(remove) || put.length > MOST_AT_ONCE || remove.length > MOST_AT_ONCE) {
      throw new Refusal(400, `Change at most ${MOST_AT_ONCE} blocks at once.`);
    }
    const wanted = put.map(timesOf);
    const shows = new Map<string, Show>();
    for (const { showId } of wanted) {
      const { id, show } = await showOf(titles, showId);
      shows.set(id, show);
    }
    const now = clock.now();
    const there = new Map(store.state.blocks.map((block) => [block.id, block]));
    const named = [...remove, ...wanted.flatMap(({ id }) => (id === undefined ? [] : [id]))];
    if (!named.every((id) => there.has(id))) throw new Refusal(404, GONE);
    if (new Set(named).size !== named.length) throw new Refusal(400, 'One block is named twice.');
    const blocks = wanted.map((block): Block => {
      const old = there.get(block.id as string);
      if (old && isDeepStrictEqual({ ...block, lock: old.lock }, { lock: undefined, ...old })) return old;
      return { ...block, id: old?.id ?? randomUUID() };
    });
    const fresh = blocks.filter((block) => there.get(block.id) !== block);
    if (fresh.some((block) => endsAt(block) <= now)) throw new Refusal(400, 'That time is over already.');
    if (fresh.some((block) => endsAt(block) <= startsAt(block))) {
      throw new Refusal(400, 'The clocks go forward in that night and skip this time.');
    }
    const took = [...new Set(named)].map((id) => there.get(id)!).filter((block) => !blocks.includes(block));

    const answer = store.change((state) => {
      state.blocks = state.blocks.filter(({ id }) => !named.includes(id));
      for (const [id, show] of shows) state.shows[id] ??= show;
      for (const block of blocks) {
        if (state.blocks.length >= MOST_BLOCKS) throw new Refusal(400, `The schedule holds at most ${MOST_BLOCKS} blocks.`);
        const other = state.blocks.find((other) => overlap(other, block));
        if (other) throw new Refusal(409, isOnAlready(state.shows[other.showId]!.name, other));
        state.blocks.push(block);
      }
      state.recentShows = [...new Set([...fresh.map(({ showId }) => showId), ...state.recentShows])];
      state.lockIn.asked = state.lockIn.asked.filter((id) => fresh.every((block) => block.id !== id));
      return { blocks: shown(state, blocks, now) };
    });
    return { ...answer, undo: canUndo(took, fresh) };
  }

  /** Does the copy, unless it would take off a block that the page did not name in `replace`. */
  function copyTo(from: string, days: number, dates: string[], replace: unknown) {
    const to = [...new Set(dates)];
    const today = dateOf(clock.now());
    if (!Array.isArray(replace)) throw new Refusal(400, 'What to replace is a list of blocks.');
    if (to.includes(from)) throw new Refusal(400, 'That is the one you copy. Choose another.');
    if (to.some((date) => addDays(date, days) <= today)) throw new Refusal(400, 'That time is over already.');
    const copied = store.change((state) => {
      if (!blocksBetween(state, from, addDays(from, days - 1)).some((block) => block.date >= from)) {
        throw new Refusal(400, 'There is nothing to copy.');
      }
      const { blocks, instead, clash } = copy(state, from, days, to, clock.now());
      if (!blocks.length) throw new Refusal(400, 'All of it would be at a time that is over already, or that the clock skips.');
      if (clash) {
        const { name } = state.shows[clash.showId]!;
        const when = `${onTheClock(clash.start)} to ${onTheClock(clash.end)}`;
        throw new Refusal(409, `${name}, ${when}, runs past midnight into what the next day begins with. Change one of them first.`);
      }
      if (instead.some((block) => !replace.includes(block.id))) {
        return { blocks: [], instead, shown: shown(state, instead, clock.now()) };
      }
      if (state.blocks.length - instead.length + blocks.length > MOST_BLOCKS) {
        throw new Refusal(400, `The schedule holds at most ${MOST_BLOCKS} blocks.`);
      }
      state.blocks = state.blocks.filter((block) => !instead.includes(block)).concat(blocks);
      return { blocks, instead, shown: [] };
    });
    if (copied.shown.length) return { copied: 0, instead: copied.shown };
    return { copied: copied.blocks.length, instead: [], undo: canUndo(copied.instead, copied.blocks) };
  }

  /** What the page says a week is. */
  async function weekFrom(from: unknown, monday: string): Promise<WeekBlock[]> {
    if (!Array.isArray(from) || from.length > MOST_AT_ONCE) throw new Refusal(400, `A week has at most ${MOST_AT_ONCE} blocks.`);
    const week = from.map((block) => {
      const { day } = (block ?? {}) as Record<string, unknown>;
      if (typeof day !== 'number' || !Number.isInteger(day) || day < 0 || day > 7) throw new Refusal(400, 'Choose a day.');
      const { showId, start, end, mustSee } = timesOf({ ...block, date: addDays(monday, day) });
      return { day, showId, start, end, mustSee };
    });
    const shows = new Map<string, Show>();
    for (const { showId } of week) if (!shows.has(showId)) shows.set(showId, (await showOf(titles, showId)).show);
    store.change((state) => shows.forEach((show, id) => (state.shows[id] ??= show)));
    return week;
  }

  function datesOf(from: unknown, to: unknown): { from: string; to: string[] } {
    if (!isDate(from)) throw new Refusal(400, 'Choose what to copy.');
    if (!Array.isArray(to) || !to.length || to.length > MOST_COPIES || !to.every(isDate)) {
      throw new Refusal(400, `Choose 1 to ${MOST_COPIES} dates to copy it to.`);
    }
    return { from, to };
  }

  return {
    'GET /api/shows': async ({ query }) => {
      const words = textOf(query.get('search'), 100);
      if (!words) throw new Refusal(400, 'Type the name of a show.');
      return { shows: await titles.search(words).catch(siteAway) };
    },

    'GET /api/show': async ({ query }) => {
      const { id, show } = await showOf(titles, query.get('id'));
      const { name, year, episodes } = show;
      const state = { ...store.state, shows: { [id]: show } };
      const next = nextEpisode(state, { showId: id, blockId: null })!;
      const breakMinutes = store.state.settings.upNextMs / 60_000;
      return { id, name, year, minutes: minutesOf(show), breakMinutes, episodes, next: { season: next.season, episode: next.episode } };
    },

    'GET /api/blocks': ({ query }) => {
      const today = dateOf(clock.now());
      const from = query.get('from') ?? today;
      const to = query.get('to') ?? '2999-12-31';
      if (!isDate(from) || !isDate(to)) throw new Refusal(400, 'Those are no dates.');
      return {
        today,
        time: timeOf(clock.now()),
        blocks: shown(store.state, blocksBetween(store.state, from, to), clock.now()),
        shows: showsOf(store.state),
        /** The last day that is filled so far. */
        repeat: store.state.repeat && { until: addDays(store.state.repeat.until, 6) },
        lockIn: { ...lockIn.progress(), pauseSeconds: store.state.settings.checkPauseMs / 1000, mostPauseSeconds: MOST_PAUSE },
      };
    },

    /** Many blocks at once: `put` are new ones and changed ones, `remove` the ids of those that go. */
    'POST /api/schedule': ({ body: { put = [], remove = [] } }) => change(put, remove),

    /** A new block, or with the `id` of one that is there, a change of it. */
    'POST /api/blocks': async ({ body }) => {
      const { blocks, undo } = await change([body], []);
      return { block: blocks[0], undo };
    },

    /**
     * Takes a show off everywhere from a date on, up to `to` or for good: then it does not come back with the week that
     * repeats either. What is over stays.
     */
    'POST /api/schedule/remove-show': ({ body: { showId, from, to = null } }) => {
      if (!isShowId(showId)) throw new Refusal(400, 'Choose a show first.');
      if (!isDate(from) || (to !== null && !isDate(to))) throw new Refusal(400, 'Those are no dates.');
      const now = clock.now();
      const before = store.state.repeat;
      const took = store.state.blocks.filter(
        (block) => block.showId === showId && block.date >= from && (to === null || block.date <= to) && endsAt(block) > now,
      );
      const isRepeated = to === null && (before?.week.some((block) => block.showId === showId) ?? false);
      if (!took.length && !isRepeated) throw new Refusal(404, 'It is not on the schedule then.');
      store.change((state) => {
        const ids = new Set(took.map(({ id }) => id));
        state.blocks = state.blocks.filter(({ id }) => !ids.has(id));
        if (!isRepeated) return;
        const week = state.repeat!.week.filter((block) => block.showId !== showId);
        state.repeat = week.length ? { ...state.repeat!, week } : null;
      });
      return { removed: took.length, undo: canUndo(took, [], before) };
    },

    'POST /api/blocks/remove': ({ body: { id } }) => change([], [id]),

    /** Takes back the last change, then the one before it, and so on. */
    'POST /api/undo': ({ body: { undo } }) => {
      const last = changes.at(-1);
      if (!last || undo !== last.undo) throw new Refusal(409, 'That cannot be undone any more: the schedule was changed again.');
      store.change((state) => {
        const put = new Set(last.put.map(({ id }) => id));
        state.blocks = state.blocks.filter(({ id }) => !put.has(id)).concat(last.took);
        state.repeat = last.repeated;
      });
      changes.pop();
      return {};
    },

    /**
     * Fills the weeks to come with the blocks of the week from `from`, or stops that. `blocks` can say what the week is
     * instead, each with its `day`: a proposal also has the days that are over already.
     */
    'POST /api/repeat': async ({ body: { on, from, blocks } }) => {
      const before = store.state.repeat;
      if (on === false) {
        repeat.stop();
        return { undo: canUndo([], [], before) };
      }
      if (on !== true || !isDate(from)) throw new Refusal(400, 'Choose the week that repeats.');
      const monday = mondayOf(from);
      const week = blocks === undefined ? weekOf(store.state, monday) : await weekFrom(blocks, monday);
      if (!week.length) throw new Refusal(400, 'Nothing is on this week yet, so there is nothing to repeat.');
      const { took, put } = repeat.start(monday, week);
      return { undo: canUndo(took, put, before) };
    },

    /** Makes the last change count in the weeks after it as well. Its Undo takes back all of it. */
    'POST /api/repeat/onward': ({ body: { undo } }) => {
      const last = changes.at(-1);
      if (!last || undo !== last.undo || last.took.length + last.put.length === 0) throw new Refusal(409, 'The schedule was changed again meanwhile.');
      if (!store.state.repeat) throw new Refusal(409, 'No week repeats now.');
      const { took, put, repeated } = last;
      const more = repeat.onward(last);
      changes.pop();
      return { undo: canUndo([...took, ...more.took], [...put, ...more.put], repeated) };
    },

    'POST /api/copy-day': ({ body }) => {
      const { from, to } = datesOf(body.from, body.to);
      return copyTo(from, 1, to, body.replace ?? []);
    },

    'POST /api/copy-week': ({ body }) => {
      const { from, to } = datesOf(body.from, body.to);
      return copyTo(mondayOf(from), 7, to.map(mondayOf), body.replace ?? []);
    },

    'POST /api/check': async ({ body: { showId, season, episode } }) => {
      if (!isShowId(showId) || !isCount(season) || !isCount(episode)) throw new Refusal(400, 'Choose an episode first.');
      // It would wait until the TV's episode plays, which can take minutes.
      if (hub.busyForTv) return { state: 'busy' };
      const available = await lockIn.check({ showId, season, episode });
      return { state: available === true ? 'available' : available === false ? 'nothing' : available };
    },
  };
}

/** What the page sends for a block, without what it must not say. */
function timesOf(from: unknown): Omit<Block, 'id' | 'lock'> & { id: unknown } {
  const { id, showId, date, start, end, mustSee = false } = (from ?? {}) as Record<string, unknown>;
  if (!isDate(date)) throw new Refusal(400, 'Choose a date.');
  if (!isTime(start) || !isTime(end)) throw new Refusal(400, 'Choose a start and an end time.');
  if (typeof mustSee !== 'boolean') throw new Refusal(400, 'Must-See is on or off.');
  if (!isShowId(showId)) throw new Refusal(400, 'Choose a show first.');
  return { id, showId, date, start, end, mustSee };
}

/** The show somebody chose on the page. */
export async function showOf(titles: Titles, id: unknown): Promise<{ id: string; show: Show }> {
  if (!isShowId(id)) throw new Refusal(400, 'Choose a show first.');
  const show = await titles.show(id).catch(siteAway);
  if (!show) throw new Refusal(404, 'No episodes are known for that show.');
  return { id, show };
}

/** Blocks as the page gets them. */
function shown(state: State, blocks: Block[], now: number) {
  const episodes = ahead(state, now);
  return blocks.map((block) => {
    const { id, showId, date, start, end, mustSee, lock } = block;
    const { name, year } = state.shows[showId]!;
    const again = lock?.nothing && endsAt(block) > now ? state.lockIn.looks[showId]?.at : undefined;
    return {
      id,
      showId,
      show: name,
      year,
      date,
      start,
      end,
      mustSee,
      over: endsAt(block) <= now,
      lock: lock?.nothing ? 'nothing' : lock ? 'locked' : isWaiting(state, block, now) ? 'checking' : 'open',
      /** When a flagged block has its next look. */
      looksAgain: again === undefined ? null : { date: dateOf(again), time: timeOf(again) },
      episodes: episodes.get(id) ?? lock?.episodes.map((episode) => ({ ...episode, checked: true })) ?? [],
    };
  });
}

/** The shows of this home, the one that was last put on the schedule first. */
function showsOf({ shows, recentShows }: State) {
  const ids = new Set([...recentShows, ...Object.keys(shows)]);
  return [...ids].map((id) => ({ id, name: shows[id]!.name, year: shows[id]!.year }));
}

function isOnAlready(name: string, { date, start, end }: Block): string {
  const day = new Date(`${date}T12:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  return `${name} is on already on ${day}, from ${onTheClock(start)} to ${onTheClock(end)}.`;
}

/** `9:30 PM` from `21:30`. */
function onTheClock(time: string): string {
  const hour = Number(time.slice(0, 2));
  return `${hour % 12 || 12}${time.slice(2)} ${hour < 12 ? 'AM' : 'PM'}`;
}

function siteAway(error: unknown): never {
  if (error instanceof TitlesAway) throw new Refusal(502, 'The site with the shows did not answer. Try again in a minute.');
  throw error;
}
