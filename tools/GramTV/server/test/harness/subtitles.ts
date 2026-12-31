// A stand-in of the OpenSubtitles add-on that Stremio uses. Every subtitle in it is made up.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface MadeUpSubtitle {
  /** As its maker named it: `Ferry.Lane.S01E01.1080p.WEB-DL.H.264-OAK`. */
  name: string;
  text: string;
  /** The file it was made for, as the add-on knows files. */
  hash?: string;
  lang?: string;
  /** What the add-on says on top of that, or otherwise. */
  more?: object;
}

export class StandInSubtitles {
  /** Every path that was asked for. */
  readonly asked: string[] = [];
  /** `silent` takes a question and never answers. */
  does: 'answers' | 'away' | 'silent' | 'talks nonsense' = 'answers';
  readonly #subtitles = new Map<string, MadeUpSubtitle[]>();
  readonly #server = createServer((request, response) => {
    const path = decodeURIComponent(request.url ?? '');
    this.asked.push(path);
    if (this.does === 'silent' || path === '/silent') return;
    if (this.does === 'away') return void response.writeHead(503).end();
    if (this.does === 'talks nonsense') return void response.end('{"subtitles": [{"lang": "eng", "url": 7}, null, "x"]}');

    const [, file, at] = /^\/file\/(.+)\/(\d+)$/.exec(path) ?? [];
    if (file) return void response.end(this.#subtitles.get(file)?.[Number(at)]?.text);

    const [, episode = '', hash] = /^\/subtitles\/series\/([^/]+?)(?:\/videoHash=(\w+)&videoSize=\d+)?\.json$/.exec(path) ?? [];
    const [, season, number] = episode.split(':').map(Number);
    const subtitles = (this.#subtitles.get(episode) ?? []).map((subtitle, at) => ({
      id: String(at),
      url: `${this.url}/file/${episode}/${at}`,
      lang: subtitle.lang ?? 'eng',
      m: hash && subtitle.hash === hash ? 'h' : 'i',
      g: '1',
      subtitleFileName: `${subtitle.name}.srt`,
      movieReleaseName: subtitle.name,
      season,
      episode: number,
      ...subtitle.more,
    }));
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ subtitles, cacheMaxAge: 172800 }));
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

  /** What there is for an episode, as `tt0000001:1:2`. */
  episode(episode: string, ...subtitles: MadeUpSubtitle[]): void {
    this.#subtitles.set(episode, subtitles);
  }
}

export interface Spoken {
  /** Which words are spoken: another number is another episode. */
  episode?: number;
  lines?: number;
  /** Seconds each line comes later. */
  late?: number;
  /** 1.04 for one made for a copy that runs slower. */
  stretch?: number;
  /** With the sounds and the speakers' names. */
  hearingImpaired?: boolean;
  /** Blocks before and after the spoken ones. */
  first?: string;
  last?: string;
}

const WORDS = ['the lamp', 'you', 'a ferry', 'to the harbour', 'is late', 'and the rain', 'tomorrow', 'we said', 'the kettle', 'no more'];

/** A subtitle with a line every 4 seconds, from the 2nd second on: 300 lines are 20 minutes. */
export function srt({ episode = 1, lines = 300, late = 0, stretch = 1, hearingImpaired = false, first = '', last = '' }: Spoken = {}): string {
  const blocks = Array.from({ length: lines }, (_, at) => {
    const words = `The ${WORDS[at % 10]} ${WORDS[(at * episode + 3) % 10]}, number ${episode * 1000 + at}.`;
    const extra = hearingImpaired && at % 10 === 0 ? '[thunder]\n' : '';
    return `${at + 1}\n${time((2 + at * 4) * stretch + late)} --> ${time((5 + at * 4) * stretch + late)}\n${extra}${words}\n`;
  });
  return [first, ...blocks, last].filter(Boolean).join('\n');
}

export function time(seconds: number): string {
  return new Date(Math.round(seconds * 1000)).toISOString().slice(11, 23).replace('.', ',');
}
