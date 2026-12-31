// What the page asks and changes about the home as a whole.
import type { Parts } from '../app.ts';
import { textOf } from '../ask.ts';
import { Refusal } from '../http.ts';
import type { Routes } from '../http.ts';

const WHY_NOT = {
  unreadable: 'That is not an install link. Copy it from the Biome’s page in Codename: Kaiju; it ends in /manifest.json.',
  'not-kaiju': 'What answers at that link is not Codename: Kaiju.',
  away: 'Codename: Kaiju did not answer at that link.',
  refused: 'Codename: Kaiju does not know that link. Copy it again from the Biome’s page.',
};

export function settingsRoutes({ hub, playback }: Parts): Routes {
  /** The install link is a key, so the page only gets where it leads. */
  const settings = () => ({ hub: hub.host === null ? null : { host: hub.host, problem: hub.problem } });

  return {
    'GET /api/settings': settings,

    'POST /api/hub-link': async ({ body }) => {
      const result = await hub.connect(textOf(body.link, 2000));
      if (result !== 'connected') throw new Refusal(400, WHY_NOT[result]);
      // What was prepared came from the link before.
      playback.drop();
      return settings();
    },
  };
}
