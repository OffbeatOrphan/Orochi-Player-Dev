// What the page asks and changes about shows and the schedule.
import { randomUUID } from 'node:crypto';

import type { Parts } from '../app.ts';
import { textOf } from '../ask.ts';
import { dateOf, isDate, isTime } from '../clock.ts';
import { Refusal } from '../http.ts';
import type { Routes } from '../http.ts';
import { blocksBetween, endsAt, nextEpisode, overlapping } from '../schedule.ts';
import type { Block } from '../schedule.ts';
import type { State } from '../store.ts';
import { isCount, isShowId, TitlesAway } from '../titles.ts';
import type { Show, Titles } from '../titles.ts';

export function calendarRoutes({ store, clock, hub, titles }: Parts): Routes {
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
      const next = nextEpisode(state, { showId: id, blockId: null })!;
      return { id, name, year, minutes, episodes, next: { season: next.season, episode: next.episode } };
    },

    'GET /api/blocks': ({ query }) => {
      const today = dateOf(clock.now());
      const from = query.get('from') ?? today;
      const to = query.get('to') ?? '2999-12-31';
      if (!isDate(from) || !isDate(to)) throw new Refusal(400, 'Those are no dates.');
      return { today, blocks: blocksBetween(store.state, from, to).map((block) => shown(store.state, block)) };
    },

    'POST /api/blocks': async ({ body }) => {
      const { date, start, end, mustSee = false } = body;
      if (!isDate(date)) throw new Refusal(400, 'Choose a date.');
      if (!isTime(start) || !isTime(end)) throw new Refusal(400, 'Choose a start and an end time.');
      if (typeof mustSee !== 'boolean') throw new Refusal(400, 'Must-See is on or off.');
      const { id: showId, show } = await showOf(titles, body.showId);
      const block: Block = { id: randomUUID(), showId, date, start, end, mustSee };
      if (endsAt(block) <= clock.now()) throw new Refusal(400, 'That time is over already.');
      return store.change((state) => {
        const other = overlapping(state, block);
        if (other) {
          const { show, start, end } = shown(state, other);
          throw new Refusal(409, `${show} is on from ${onTheClock(start)} to ${onTheClock(end)} already.`);
        }
        state.shows[showId] ??= show;
        state.blocks.push(block);
        return { block: shown(state, block) };
      });
    },

    'POST /api/check': async ({ body: { showId, season, episode } }) => {
      if (!isShowId(showId) || !isCount(season) || !isCount(episode)) throw new Refusal(400, 'Choose an episode first.');
      // It would wait until the TV's episode plays, which can take minutes.
      if (hub.busyForTv) return { state: 'busy' };
      const available = await hub.available({ showId, season, episode });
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

/** A block as the page gets it. */
function shown(state: State, block: Block) {
  const { id, showId, date, start, end, mustSee } = block;
  const { name, year } = state.shows[showId]!;
  return { id, showId, show: name, year, date, start, end, mustSee };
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
