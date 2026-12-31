// What "Build my week" keeps for the next time: the shows, their marks and the hours. The page makes the proposal itself.
import type { Parts } from '../app.ts';
import { isTime } from '../clock.ts';
import { Refusal } from '../http.ts';
import type { Routes } from '../http.ts';
import { minutesOf } from '../schedule.ts';
import type { Plan } from '../store.ts';
import { showOf } from './calendar.ts';

const MOST_SHOWS = 60;

export function planRoutes({ store, titles }: Parts): Routes {
  const plan = () => {
    const { plan, shows, settings } = store.state;
    return {
      ...plan,
      breakMinutes: settings.upNextMs / 60_000,
      shows: plan.shows.map((own) => {
        const show = shows[own.id]!;
        return { ...own, name: show.name, year: show.year, minutes: minutesOf(show) };
      }),
    };
  };

  return {
    'GET /api/plan': plan,

    'POST /api/plan': async ({ body }) => {
      const { from, to, peakFrom, peakTo, inARow = 1 } = body;
      if (!isTime(from) || !isTime(to) || !isTime(peakFrom) || !isTime(peakTo)) throw new Refusal(400, 'Choose the hours.');
      if (!Array.isArray(body.shows) || body.shows.length > MOST_SHOWS) throw new Refusal(400, `Pick at most ${MOST_SHOWS} shows.`);
      if (inARow !== 1 && inARow !== 2 && inARow !== 3) throw new Refusal(400, 'Choose 1 to 3 episodes in a row.');
      const shows = body.shows.map(marksOf);
      const found: Awaited<ReturnType<typeof showOf>>[] = [];
      for (const { id } of shows) found.push(await showOf(titles, id));
      store.change((state) => {
        for (const { id, show } of found) state.shows[id] ??= show;
        state.plan = { shows, from, to, peakFrom, peakTo, inARow };
      });
      return plan();
    },
  };
}

function marksOf(from: unknown): Plan['shows'][number] {
  const { id, isFavorite, mustWatch } = (from ?? {}) as Record<string, unknown>;
  if (typeof id !== 'string') throw new Refusal(400, 'Choose a show first.');
  if (typeof isFavorite !== 'boolean') throw new Refusal(400, 'A show is a favorite or not.');
  if (mustWatch === null) return { id, isFavorite, mustWatch };
  const { start, days } = (mustWatch ?? {}) as Record<string, unknown>;
  const isDay = (day: unknown) => Number.isInteger(day) && (day as number) >= 0 && (day as number) <= 6;
  if (!isTime(start) || !Array.isArray(days) || !days.length || days.length > 7 || !days.every(isDay)) {
    throw new Refusal(400, 'A must-watch show has a time and at least one day.');
  }
  return { id, isFavorite, mustWatch: { start, days } };
}
