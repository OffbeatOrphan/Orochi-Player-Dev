// A stand-in of Codename: Kaiju: it answers like the real one, and a test says what each episode does.
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * - `plays`: Pulse Hunt finds a copy (what every episode does until a test says otherwise)
 * - `empty`: nothing was found; the list is empty
 * - `never-plays`: the one entry of a list whose every copy the Biome rules out
 * - `fails`: Pulse Hunt serves the video that says why nothing plays. The Survey cannot know that and says `yes`
 * - `elsewhere`: Pulse Hunt sends one to an address outside the install link
 * - `away`: 503, as while the Hub starts
 * - `refused`: 404, as for a replaced key
 * - `endless`: Pulse Hunt never comes to an end, and the Survey cannot tell
 */
export type Does = 'plays' | 'empty' | 'never-plays' | 'fails' | 'elsewhere' | 'away' | 'refused' | 'endless';

/** The copy that plays, and what the list says. */
export interface Copy {
  /** The file itself, `film()` for one. Without it, the address of the video answers with an error. */
  file?: Buffer;
  /** The address of the video takes a question and never answers. */
  silent?: boolean;
  /** The releases on the list, with their sizes as the Hub shows them. */
  releases?: { name: string; size?: string }[];
}

/** The size of what `film` makes. */
export const FILM_BYTES = 200_000;

/** The start of a Matroska file that says its length and its title, and nothing but zeros after that. */
export function film({ minutes, title = '' }: { minutes: number; title?: string }): Buffer {
  const file = Buffer.alloc(FILM_BYTES);
  const length = Buffer.alloc(8);
  length.writeDoubleBE(minutes * 60_000);
  const part = (id: string, data: Buffer) => Buffer.concat([Buffer.from(id, 'hex'), Buffer.from([0x80 | data.length]), data]);
  const info = Buffer.concat([
    part('2ad7b1', Buffer.from('0f4240', 'hex')),
    part('4489', length),
    part('7ba9', Buffer.from(title)),
  ]);
  Buffer.concat([Buffer.from('1a45dfa3801853806701ffffffffffffff', 'hex'), part('1549a966', info)]).copy(file);
  return file;
}

export const KEY = 'k3y-of-the-stand-in';

export class StandInHub {
  /** The episodes whose list was asked for, in order, as `tt0000001:1:2`. */
  readonly asked: string[] = [];
  /** What the Survey was asked, in order, as `tt0000001:1:2`, with the episodes as they were written. */
  readonly surveyed: string[] = [];
  /** When each of them was asked, by the computer's own clock. */
  readonly surveyedAt: number[] = [];
  /** Its switch. `missing`: a Hub from before there was a Survey. */
  survey: 'on' | 'off' | 'missing' = 'on';
  /** What it says beside `unknown`, when it says it. */
  retryAfterS: number | null = null;
  /** The videos that were opened, in order. */
  readonly opened: string[] = [];
  /** The most requests that were open at the same time. */
  mostAtOnce = 0;
  /** The next answers of the manifest itself. */
  manifest: 'kaiju' | 'another add-on' | 'away' | 'refused' = 'kaiju';

  readonly #does = new Map<string, Does>();
  readonly #copies = new Map<string, Copy>();
  /** The parts of videos that were asked for, in order. */
  readonly parts: string[] = [];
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

  copy(episode: string, copy: Copy): void {
    this.#copies.set(episode, copy);
  }

  /** Holds back the list of an episode, and the Survey's answer about it, until the function it gives is called. Only that one lets it go. */
  hold(episode: string): () => void {
    if (this.#gates.has(episode)) throw new Error(`${episode} is held back already.`);
    const { promise, resolve } = Promise.withResolvers<void>();
    this.#gates.set(episode, promise);
    return () => {
      this.#gates.delete(episode);
      resolve();
    };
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

    const season = /^\/survey\/series\/([^:]+:\d+)\.json$/.exec(path)?.[1];
    if (season && this.survey !== 'missing') {
      if (this.survey === 'off') return json({ survey: 'off' }, 409);
      const number = url.searchParams.get('episodes') ?? '';
      const episode = `${season}:${number}`;
      this.surveyed.push(episode);
      this.surveyedAt.push(performance.now());
      await this.#gates.get(episode);
      const does = this.#does.get(episode) ?? 'plays';
      if (does === 'away') return json({}, 503);
      if (does === 'refused') return json({}, 404);
      const says = { empty: 'no', 'never-plays': 'no', endless: 'unknown', plays: 'yes', fails: 'yes', elsewhere: 'yes' }[does];
      const again = says === 'unknown' && this.retryAfterS !== null && { retryAfterS: this.retryAfterS };
      return json({ episodes: { [number]: says }, searches: 1, ...again });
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
          ...(this.#copies.get(episode)?.releases ?? []).map(({ name, size }) => ({
            name: 'Kaiju 1080p',
            title: `Some show\n${size ?? ''} | 3 days`,
            url: `http://hub.example:7000${base}/play/stream/x?t=${Buffer.from(JSON.stringify({ ty: 'series', title: name })).toString('base64url')}`,
          })),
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
    if (path === '/play/v') this.opened.push(url.searchParams.get('path') ?? '');
    if (path === '/play/v' && this.#copies.get(url.searchParams.get('path') ?? '')?.silent) return;
    const file = path === '/play/v' ? this.#copies.get(url.searchParams.get('path') ?? '')?.file : undefined;
    if (file) {
      const range = request.headers.range ?? '';
      this.parts.push(range);
      const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(range) ?? [];
      if (!from) return void response.writeHead(200).end(file);
      const part = file.subarray(Number(from), Number(to) + 1);
      response.writeHead(206, { 'content-range': `bytes ${from}-${Number(from) + part.length - 1}/${file.length}` });
      return void response.end(part);
    }
    json({}, 404);
  }
}
