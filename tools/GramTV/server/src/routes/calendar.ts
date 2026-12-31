// What the page asks and changes about shows and the schedule.
import { randomUUID } from 'node:crypto';

import type { Parts } from '../app.ts';
import { textOf } from '../ask.ts';
import { addDays, dateOf, isDate, isTime, mondayOf, timeOf } from '../clock.ts';
import { Refusal } from '../http.ts';
import type { Routes } from '../http.ts';
import { isWaiting } from '../lockin.ts';
import { ahead, blocksBetween, copy, endsAt, nextEpisode, overlap, startsAt } from '../schedule.ts';
import type { Block } from '../schedule.ts';
import type { State } from '../store.ts';
import { isCount, isShowId, TitlesAway } from '../titles.ts';
import type { Show, Titles } from '../titles.ts';
import { MOST_PAUSE } from './lockin.ts';

const GONE = 'That block is not on the schedule any more.';

const MOST_COPIES = 60;
const MOST_BLOCKS = 5_000;

export function calendarRoutes({ store, clock, hub, titles, lockIn }: Parts): Routes {
  /** Does the copy, unless it would take off a block that the page did not name in `replace`. */
  function copyTo(from: string, days: number, dates: string[], replace: unknown) {
    const to = [...new Set(dates)];
    const today = dateOf(clock.now());
    if (!Array.isArray(replace)) throw new Refusal(400, 'What to replace is a list of blocks.');
    if (to.includes(from)) throw new Refusal(400, 'That is the one you copy. Choose another.');
    if (to.some((date) => addDays(date, days) <= today)) throw new Refusal(400, 'That time is over already.');
    return store.change((state) => {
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
        return { copied: 0, instead: shown(state, instead, clock.now()) };
      }
      if (state.blocks.length - instead.length + blocks.length > MOST_BLOCKS) {
        throw new Refusal(400, `The schedule holds at most ${MOST_BLOCKS} blocks.`);
      }
      state.blocks = state.blocks.filter((block) => !instead.includes(block)).concat(blocks);
      return { copied: blocks.length, instead: [] };
    });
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
      const { name, year, minutes, episodes } = show;
      const state = { ...store.state, shows: { [id]: show } };
      const next = nextEpisode(state, { showId: id, blockId: null }, clock.now())!;
      return { id, name, year, minutes, episodes, next: { season: next.season, episode: next.episode } };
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
        lockIn: { ...lockIn.progress(), pauseSeconds: store.state.settings.checkPauseMs / 1000, mostPauseSeconds: MOST_PAUSE },
      };
    },

    /** A new block, or with the `id` of one that is there, a change of it. */
    'POST /api/blocks': async ({ body }) => {
      const { id = randomUUID(), date, start, end, mustSee = false } = body;
      if (!isDate(date)) throw new Refusal(400, 'Choose a date.');
      if (!isTime(start) || !isTime(end)) throw new Refusal(400, 'Choose a start and an end time.');
      if (typeof mustSee !== 'boolean') throw new Refusal(400, 'Must-See is on or off.');
      const { id: showId, show } = await showOf(titles, body.showId);
      const old = store.state.blocks.find((block) => block.id === id);
      if (body.id !== undefined && !old) throw new Refusal(404, GONE);
      const block: Block = { id: id as string, showId, date, start, end, mustSee };
      if (endsAt(block) <= clock.now()) throw new Refusal(400, 'That time is over already.');
      if (endsAt(block) <= startsAt(block)) throw new Refusal(400, 'The clocks go forward in that night and skip this time.');
      return store.change((state) => {
        state.blocks = state.blocks.filter((other) => other.id !== block.id);
        if (state.blocks.length >= MOST_BLOCKS) {
          throw new Refusal(400, `The schedule holds at most ${MOST_BLOCKS} blocks.`);
        }
        const other = state.blocks.find((other) => overlap(other, block));
        if (other) {
          const { showId, start, end } = other;
          throw new Refusal(409, `${state.shows[showId]!.name} is on from ${onTheClock(start)} to ${onTheClock(end)} already.`);
        }
        state.shows[showId] ??= show;
        state.blocks.push(block);
        state.recentShows = [showId, ...state.recentShows.filter((id) => id !== showId)];
        state.lockIn.asked = state.lockIn.asked.filter((id) => id !== block.id);
        return { block: shown(state, [block], clock.now())[0] };
      });
    },

    'POST /api/blocks/remove': ({ body: { id } }) =>
      store.change((state) => {
        const kept = state.blocks.filter((block) => block.id !== id);
        if (kept.length === state.blocks.length) throw new Refusal(404, GONE);
        state.blocks = kept;
        return {};
      }),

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

/** `9:30 PM` from `21:30`. */
function onTheClock(time: string): string {
  const hour = Number(time.slice(0, 2));
  return `${hour % 12 || 12}${time.slice(2)} ${hour < 12 ? 'AM' : 'PM'}`;
}

function siteAway(error: unknown): never {
  if (error instanceof TitlesAway) throw new Refusal(502, 'The site with the shows did not answer. Try again in a minute.');
  throw error;
}
