// A stand-in of Codename: Kaiju: it answers like the real one, and a test says what each episode does.
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * - `plays`: Pulse Hunt finds a copy (what every episode does until a test says otherwise)
 * - `empty`: nothing was found; the list is empty
 * - `never-plays`: the one entry of a list whose every copy the Biome rules out
 * - `fails`: Pulse Hunt serves the video that says why nothing plays
 * - `elsewhere`: Pulse Hunt sends one to an address outside the install link
 * - `away`: 503, as while the Hub starts
 * - `refused`: 404, as for a replaced key
 * - `endless`: Pulse Hunt never comes to an end
 */
export type Does = 'plays' | 'empty' | 'never-plays' | 'fails' | 'elsewhere' | 'away' | 'refused' | 'endless';

export const KEY = 'k3y-of-the-stand-in';

export class StandInHub {
  /** The episodes whose list was asked for, in order, as `tt0000001:1:2`. */
  readonly asked: string[] = [];
  /** The most requests that were open at the same time. */
  mostAtOnce = 0;
  /** The next answers of the manifest itself. */
  manifest: 'kaiju' | 'another add-on' | 'away' | 'refused' = 'kaiju';

  readonly #does = new Map<string, Does>();
  readonly #gates = new Map<string, Promise<void>>();
  readonly #server = createServer((request, response) => void this.#answer(request, response));
  #open = 0;
  #port = 0;

  async start(): Promise<void> {
    await new Promise<void>((done) => this.#server.listen(this.#port, '127.0.0.1', done));
    this.#port = (this.#server.address() as AddressInfo).port;
  }

  /** Stops it. `start` brings it back at the same address. */
  async stop(): Promise<void> {
    if (!this.#server.listening) return;
    const closed = new Promise((done) => this.#server.close(done));
    this.#server.closeAllConnections();
    await closed;
  }

  get host(): string {
    return `127.0.0.1:${this.#port}`;
  }

  get link(): string {
    return `http://${this.host}/stremio/${KEY}/manifest.json`;
  }

  /** The address the TV gets for an episode that plays. */
  video(episode: string): string {
    return `http://${this.host}/stremio/${KEY}/play/v?path=${encodeURIComponent(episode)}`;
  }

  episode(episode: string, does: Does): void {
    this.#does.set(episode, does);
  }

  /** Holds back the list of an episode until the function it gives is called. */
  hold(episode: string): () => void {
    let open = () => {};
    this.#gates.set(episode, new Promise((done) => (open = done)));
    return open;
  }

  async #answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    this.mostAtOnce = Math.max(this.mostAtOnce, ++this.#open);
    response.on('close', () => this.#open--);

    const url = new URL(request.url ?? '/', 'http://hub.example');
    const [, path = ''] = url.pathname.split(`/stremio/${KEY}`);
    const json = (body: unknown, status = 200) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    // The real one can name another address of itself than the link has.
    const goTo = (to: string) => {
      response.writeHead(302, { location: `http://hub.example:7000${to}` });
      response.end();
    };
    const base = `/stremio/${KEY}`;

    if (path === '/manifest.json') {
      if (this.manifest === 'away') return json({}, 503);
      if (this.manifest === 'refused') return json({}, 404);
      return json({ id: this.manifest === 'kaiju' ? 'com.codenamekaiju.addon' : 'org.example.other' });
    }

    const list = /^\/stream\/series\/(.+)\.json$/.exec(path);
    if (list) {
      const episode = decodeURIComponent(list[1]!);
      this.asked.push(episode);
      await this.#gates.get(episode);
      const does = this.#does.get(episode) ?? 'plays';
      if (does === 'away') return json({}, 503);
      if (does === 'refused') return json({}, 404);
      if (does === 'empty') return json({ streams: [] });
      const entry = does === 'never-plays' ? 'never-plays' : `play-entry?t=${encodeURIComponent(episode)}&rc=0`;
      return json({
        streams: [
          { name: 'Pulse Hunt', url: `http://hub.example:7000${base}/play/stream/${entry}` },
          { name: 'Another copy', url: `http://hub.example:7000${base}/play/stream/other` },
        ],
      });
    }

    if (path === '/play/stream/play-entry') {
      const episode = url.searchParams.get('t') ?? '';
      const round = Number(url.searchParams.get('rc'));
      const does = this.#does.get(episode) ?? 'plays';
      if (does === 'fails') {
        response.writeHead(200, { 'content-type': 'video/mp4' });
        return void response.end('the video that says why');
      }
      if (does === 'elsewhere') return goTo('/admin/play/v');
      if (does === 'endless' || round < 2) {
        if (does === 'endless') await new Promise((done) => setTimeout(done, 50));
        return goTo(`${base}/play/stream/play-entry?t=${encodeURIComponent(episode)}&rc=${round + 1}`);
      }
      return goTo(`${base}/play/v?path=${encodeURIComponent(episode)}`);
    }
    json({}, 404);
  }
}
