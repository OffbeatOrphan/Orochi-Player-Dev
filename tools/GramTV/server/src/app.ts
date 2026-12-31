// Puts the parts together and opens the door.
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

import type { Clock } from './clock.ts';
import { webServer } from './http.ts';
import { Hub } from './hub.ts';
import { Playback } from './playback.ts';
import { Remote } from './remote.ts';
import { calendarRoutes } from './routes/calendar.ts';
import { nowRoutes } from './routes/now.ts';
import { settingsRoutes } from './routes/settings.ts';
import { subtitleRoutes } from './routes/subtitles.ts';
import { tvRoutes } from './routes/tv.ts';
import { Store } from './store.ts';
import { Subtitles } from './subtitles.ts';
import { Titles } from './titles.ts';

export interface Options {
  /** Where the state file lives. */
  folder: string;
  /** 0 for any free one. */
  port: number;
  /** The address to listen at. Without one, the whole home network can ask. */
  host?: string;
  titlesUrl: string;
  subtitlesUrl: string;
  clock: Clock;
}

export interface Parts {
  store: Store;
  clock: Clock;
  hub: Hub;
  titles: Titles;
  subtitles: Subtitles;
  playback: Playback;
  remote: Remote;
}

export interface App {
  url: string;
  stop(): Promise<void>;
}

export async function start({ folder, port, host, titlesUrl, subtitlesUrl, clock }: Options): Promise<App> {
  const store = new Store(folder);
  const hub = new Hub(store);
  const titles = new Titles(store, clock, titlesUrl);
  const subtitles = new Subtitles(store, subtitlesUrl);
  const playback = new Playback(store, clock, hub, titles, subtitles);
  const remote = new Remote(store, clock, hub, playback);
  const parts: Parts = { store, clock, hub, titles, subtitles, playback, remote };

  const routes = {
    ...calendarRoutes(parts),
    ...nowRoutes(parts),
    ...settingsRoutes(parts),
    ...tvRoutes(parts),
    ...subtitleRoutes(parts),
  };
  const server = webServer(routes, join(import.meta.dirname, '../web'));
  await new Promise<void>((done, failed) => server.once('error', failed).listen(port, host, done));

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    async stop() {
      playback.close();
      remote.close();
      hub.close();
      const closed = new Promise((done) => server.close(done));
      server.closeAllConnections();
      await closed;
    },
  };
}
