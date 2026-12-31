// What the page asks and changes about the home as a whole.
import type { Parts } from '../app.ts';
import { textOf } from '../ask.ts';
import { Refusal } from '../http.ts';
import type { Routes } from '../http.ts';
import { showOf } from './calendar.ts';

const MINUTE = 60_000;
/** What fits on a card of the TV, and how long it may keep her waiting. */
const MOST_LETTERS = 80;
const MOST_MINUTES = 5;

const WHY_NOT = {
  unreadable: 'That is not an install link. Copy it from the Biome’s page in Codename: Kaiju; it ends in /manifest.json.',
  'not-kaiju': 'What answers at that link is not Codename: Kaiju.',
  away: 'Codename: Kaiju did not answer at that link.',
  refused: 'Codename: Kaiju does not know that link. Copy it again from the Biome’s page.',
};

export function settingsRoutes({ store, hub, titles, playback }: Parts): Routes {
  const cards = () => {
    const { words, settings } = store.state;
    return { ...words, breakMinutes: settings.upNextMs / MINUTE, welcomeMinutes: settings.welcomeMs / MINUTE };
  };
  const chosen = (id: string | null) => {
    const show = id === null ? undefined : store.state.shows[id];
    return show ? { id, name: show.name, year: show.year } : null;
  };
  const settings = () => ({
    /** The install link is a key, so the page only gets where it leads. */
    hub: hub.host === null ? null : { host: hub.host, problem: hub.problem },
    comfort: { overnight: chosen(store.state.comfort.overnight), backup: chosen(store.state.comfort.backup) },
    safetyNet: [...new Set(Object.values(store.state.comfort))].map(chosen).filter((show) => show !== null),
    cards: cards(),
    limits: { letters: MOST_LETTERS, minutes: MOST_MINUTES },
  });

  return {
    'GET /api/settings': settings,

    'POST /api/hub-link': async ({ body }) => {
      const result = await hub.connect(textOf(body.link, 2000));
      if (result !== 'connected') throw new Refusal(400, WHY_NOT[result]);
      // What was prepared came from the link before.
      playback.drop();
      return settings();
    },

    'POST /api/comfort': async ({ body: { which, showId } }) => {
      if (which !== 'overnight' && which !== 'backup') throw new Refusal(400, 'There is no such fallback show.');
      const { id, show } = showId === null ? { id: null, show: null } : await showOf(titles, showId);
      store.change((state) => {
        if (id !== null) state.shows[id] ??= show;
        state.comfort[which] = id;
      });
      return settings();
    },

    /** For now the two fallback shows stand for it, until the net takes any number. */
    'POST /api/safety-net': async ({ body }) => {
      if (typeof body.on !== 'boolean') throw new Refusal(400, 'The safety net has a show or not.');
      const { id, show } = await showOf(titles, body.showId);
      store.change((state) => {
        state.shows[id] ??= show;
        const { overnight, backup } = state.comfort;
        const kept = [...new Set([overnight, backup])].filter((other) => other !== null && other !== id);
        const net = body.on ? [...kept.slice(0, 1), id] : kept;
        state.comfort = { overnight: net[0] ?? null, backup: net.at(-1) ?? null };
      });
      return settings();
    },

    'POST /api/cards': ({ body }) => {
      const [morning, afternoon, evening, signature] = [body.morning, body.afternoon, body.evening, body.signature].map(wordsOf);
      const [upNextMs, welcomeMs] = [body.breakMinutes, body.welcomeMinutes].map(pauseOf);
      store.change((state) => {
        Object.assign(state.words, { morning, afternoon, evening, signature });
        Object.assign(state.settings, { upNextMs, welcomeMs });
      });
      return settings();
    },
  };
}

function wordsOf(from: unknown): string {
  if (typeof from !== 'string' || from.trim().length > MOST_LETTERS) {
    throw new Refusal(400, `A greeting or signature has ${MOST_LETTERS} characters at most.`);
  }
  return textOf(from, MOST_LETTERS);
}

function pauseOf(minutes: unknown): number {
  if (typeof minutes !== 'number' || !(minutes >= 0 && minutes <= MOST_MINUTES)) {
    throw new Refusal(400, `Choose 0 to ${MOST_MINUTES} minutes.`);
  }
  return Math.round(minutes * MINUTE);
}
