// Puts the parts together and opens the door.
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

import type { Clock } from './clock.ts';
import { webServer } from './http.ts';
import { Hub } from './hub.ts';
import { LockIn } from './lockin.ts';
import { Playback } from './playback.ts';
import { Remote } from './remote.ts';
import { Repeat } from './repeat.ts';
import { calendarRoutes } from './routes/calendar.ts';
import { lockInRoutes } from './routes/lockin.ts';
import { nowRoutes } from './routes/now.ts';
import { planRoutes } from './routes/plan.ts';
import { settingsRoutes } from './routes/settings.ts';
import { subtitleRoutes } from './routes/subtitles.ts';
import { tvRoutes } from './routes/tv.ts';
import type { SiteOptions } from './site.ts';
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
  /** Optional site transport override for tests. */
  site?: SiteOptions;
}

export interface Parts {
  store: Store;
  clock: Clock;
  hub: Hub;
  titles: Titles;
  subtitles: Subtitles;
  playback: Playback;
  lockIn: LockIn;
  remote: Remote;
  repeat: Repeat;
}

export interface App {
  url: string;
  stop(): Promise<void>;
}

export async function start({ folder, port, host, titlesUrl, subtitlesUrl, clock, site }: Options): Promise<App> {
  const store = new Store(folder, clock);
  const hub = new Hub(store);
  const titles = new Titles(store, clock, titlesUrl, site);
  const subtitles = new Subtitles(store, subtitlesUrl, site);
  const playback = new Playback(store, clock, hub, titles, subtitles);
  const lockIn = new LockIn(store, clock, hub);
  const remote = new Remote(store, clock, hub, playback);
  const repeat = new Repeat(store, clock, lockIn);
  const parts: Parts = { store, clock, hub, titles, subtitles, playback, lockIn, remote, repeat };

  const routes = {
    ...calendarRoutes(parts),
    ...lockInRoutes(parts),
    ...nowRoutes(parts),
    ...planRoutes(parts),
    ...settingsRoutes(parts),
    ...tvRoutes(parts),
    ...subtitleRoutes(parts),
  };
  const server = webServer(routes, join(import.meta.dirname, '../web'), (text) => hub.redact(text));
  await new Promise<void>((done, failed) => server.once('error', failed).listen(port, host, done));
  for (const [id, { fetchedAt }] of Object.entries(store.state.shows)) if (fetchedAt === 0) titles.renew(id);
  // What was under way when the server went off. The TV goes first.
  playback.resume();
  lockIn.goOn();
  repeat.begin();

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    async stop() {
      repeat.close();
      lockIn.close();
      playback.close();
      remote.close();
      hub.close();
      const closed = new Promise((done) => server.close(done));
      server.closeAllConnections();
      await closed;
    },
  };
}
