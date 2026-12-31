// A stand-in of Cinemeta, the site with the names and episodes of shows. All its shows are made up.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface MadeUpShow {
  id: string;
  name: string;
  year?: string;
  runtime?: string;
  description?: string;
  /** How many episodes each season has. */
  seasons: number[];
  /** Episodes on top of those, as the site writes them. */
  more?: object[];
}

export class StandInTitles {
  /** Every path that was asked for. */
  readonly asked: string[] = [];
  away = false;
  readonly #shows = new Map<string, MadeUpShow>();
  readonly #server = createServer((request, response) => {
    const path = decodeURIComponent(request.url ?? '');
    this.asked.push(path);
    const json = (body: unknown, status = 200) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    if (this.away) return json({}, 503);

    const words = /^\/catalog\/series\/top\/search=(.*)\.json$/.exec(path)?.[1]?.toLowerCase();
    if (words !== undefined) {
      const found = [...this.#shows.values()].filter((show) => show.name.toLowerCase().includes(words));
      return json({ metas: found.map((show) => ({ id: show.id, type: 'series', name: show.name, releaseInfo: show.year })) });
    }
    const show = this.#shows.get(/^\/meta\/series\/(.*)\.json$/.exec(path)?.[1] ?? '');
    if (!show) return json({});
    const videos = show.seasons.flatMap((count, season) =>
      Array.from({ length: count }, (_, at) => ({
        season: season + 1,
        episode: at + 1,
        name: `${show.name} ${season + 1}x${at + 1}`,
        overview: `About ${show.name} ${season + 1}x${at + 1}.`,
        released: `199${season}-0${Math.min(9, at + 1)}-15T00:00:00.000Z`,
      })),
    );
    json({
      meta: {
        id: show.id,
        name: show.name,
        releaseInfo: show.year,
        runtime: show.runtime ?? '22 min',
        description: show.description ?? `The story of ${show.name}.`,
        videos: [{ season: 0, episode: 1, name: 'A special' }, ...videos, ...(show.more ?? [])],
      },
    });
  });

  async start(): Promise<void> {
    await new Promise<void>((done) => this.#server.listen(0, '127.0.0.1', done));
  }

  async stop(): Promise<void> {
    const closed = new Promise((done) => this.#server.close(done));
    this.#server.closeAllConnections();
    await closed;
  }

  get url(): string {
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  /** Adds a show, or puts a changed one in its place. */
  show(show: MadeUpShow): void {
    this.#shows.set(show.id, show);
  }
}
