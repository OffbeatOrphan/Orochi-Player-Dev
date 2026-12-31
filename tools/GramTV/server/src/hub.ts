// The one place that talks to Codename: Kaiju. It never logs an address, as each one holds the install link's key.
import { field, readJson, textOf } from './ask.ts';
import type { Listed } from './copy.ts';
import type { EpisodeNumber } from './schedule.ts';
import type { Store } from './store.ts';

export interface HubEpisode extends EpisodeNumber {
  showId: string;
}

/** Why nothing can be asked right now. It never says anything about an episode. */
export type HubProblem = 'no-link' | 'away' | 'refused';

/** A video that plays. */
export interface HubVideo {
  url: string;
  /** The releases on the episode's list. Which of them this one is, the Hub does not say. */
  listed: Listed[];
}

/** `silent`: the Hub was there a moment before and then gave no answer about this episode. */
export type Hunt =
  | ({ got: 'video' } & HubVideo)
  | { got: 'fail'; reason: string }
  | { got: HubProblem | 'stopped' | 'silent' };

/** What a check found out. */
export interface Checked {
  /** `unknown`: nobody can tell for now. `outdated`: this Codename: Kaiju has no Survey yet, which says nothing about the episode. */
  got: boolean | 'unknown' | 'outdated' | HubProblem;
  /** With `unknown`: when it makes sense to ask again, when the Hub said it. */
  againMs: number | null;
}

const ADDON_ID = 'com.codenamekaiju.addon';
const MANIFEST = '/manifest.json';
const MOST_STEPS = 600;
const CHECK_MS = 15_000;
const LIST_LIMIT = 16 * 1024 * 1024;
const SURVEY_LIMIT = 64 * 1024;

/** One thing to ask the Hub. `work` ends soon after its signal says stop. */
interface Job {
  forTv: boolean;
  stop: AbortController;
  work: (stop: AbortSignal) => Promise<void>;
}

/** Thrown inside this file only. */
class NoAnswer extends Error {
  readonly problem: HubProblem | 'stopped';
  constructor(problem: HubProblem | 'stopped') {
    super(problem);
    this.problem = problem;
  }
}

export class Hub {
  readonly #store: Store;
  readonly #waiting: Job[] = [];
  #running: Job | null = null;
  /** While the TV's episode is prepared and until it starts: another list would stop the Hub's work on it. */
  #held = false;
  #holdEnds: NodeJS.Timeout | undefined;
  #problem: 'away' | 'refused' | null = null;
  #survey: 'on' | 'off' | 'missing' | null = null;
  #closed = false;

  constructor(store: Store) {
    this.#store = store;
  }

  /** What the last answer of the Hub was, `null` when it was a good one. */
  get problem(): HubProblem | null {
    return this.#store.state.hub.link === null ? 'no-link' : this.#problem;
  }

  /** What the Hub's Survey was when it was asked last: there, switched off, or not in it yet. `null` before that. */
  get survey(): 'on' | 'off' | 'missing' | null {
    return this.#survey;
  }

  /** Where it runs, safe to show. */
  get host(): string | null {
    const link = this.#store.state.hub.link;
    return link === null ? null : new URL(link).host;
  }

  /** Strips the install link's secret path or key from a text before it is shown or logged. */
  redact(text: string): string {
    const link = this.#store.state.hub.link;
    if (!link || !text) return text;
    const prefix = base(link);
    const key = prefix.split('/').at(-1) ?? '';
    const secrets = [prefix, ...(key.length >= 4 ? [key, encodeURIComponent(key)] : [])];
    let clean = text;
    for (const secret of new Set(secrets)) {
      if (secret) clean = clean.replaceAll(secret, '[redacted]');
    }
    return clean;
  }

  /** Whether an episode for the TV is being prepared, so that nothing else is asked. */
  get busyForTv(): boolean {
    return this.#held;
  }

  /** Keeps an install link when Codename: Kaiju answers at it. Otherwise nothing changes, and it says why. */
  async connect(text: string): Promise<'connected' | 'unreadable' | 'not-kaiju' | 'away' | 'refused'> {
    const link = readLink(text);
    if (!link) return 'unreadable';
    let answer;
    try {
      answer = await fetch(link, { redirect: 'manual', signal: AbortSignal.timeout(CHECK_MS) });
    } catch {
      return 'away';
    }
    const problem = problemOf(answer);
    if (problem) {
      await answer.body?.cancel().catch(() => {});
      return problem;
    }
    const manifest = await readJson(answer, 64 * 1024);
    if (field(manifest, 'id') !== ADDON_ID) return 'not-kaiju';
    this.#store.change((state) => (state.hub.link = link));
    this.#problem = null;
    this.#survey = null;
    return 'connected';
  }

  /**
   * Finds a video of an episode for the TV. It goes before everything else, and stops a check that is under way,
   * which then starts again later. From now on checks stand still until `release`, whatever it finds, or until a video
   * was not started in time.
   */
  async hunt(episode: HubEpisode, dropped: AbortSignal): Promise<Hunt> {
    const { huntMs, unstartedMs } = this.#store.state.settings;
    clearTimeout(this.#holdEnds);
    this.#held = true;
    const found = await this.#ask<Hunt>(true, async (stop) => {
      const limit = AbortSignal.timeout(huntMs);
      let isThere = false;
      try {
        await this.#greet(stop);
        isThere = true;
        return await this.#hunt(episode, AbortSignal.any([stop, dropped, limit]));
      } catch (error) {
        if (!(error instanceof NoAnswer)) throw error;
        if (error.problem === 'stopped' && limit.aborted && !dropped.aborted && !stop.aborted) {
          return { got: 'fail', reason: 'Codename: Kaiju found no copy that plays in time.' };
        }
        return { got: isThere && error.problem !== 'stopped' ? 'silent' : error.problem };
      }
    });
    // Another hunt can have begun while a dropped one came to its end: the hold is that one's.
    if (dropped.aborted) return { got: 'stopped' };
    if (found.got === 'video') this.hold(unstartedMs);
    return found;
  }

  /** Checks stand still for an episode that is ready: until `release`, or until it was not started in time. */
  hold(ms: number): void {
    clearTimeout(this.#holdEnds);
    this.#held = true;
    this.#holdEnds = setTimeout(() => this.release(), ms).unref();
  }

  /** The TV needs nothing more for now: checks may go on. */
  release(): void {
    clearTimeout(this.#holdEnds);
    this.#held = false;
    this.#turn();
  }

  /** Whether the Hub is there at all, and takes the link. */
  async answers(): Promise<boolean> {
    try {
      await this.#greet(new AbortController().signal);
      return true;
    } catch (error) {
      if (!(error instanceof NoAnswer)) throw error;
      return false;
    }
  }

  /**
   * Whether there is something to play for an episode. The Hub's Survey says it, without a list or a press of play. Only
   * while that is switched off, it is the full way: whether the Hub comes up with a video, as for somebody who presses
   * play, and the video itself is not opened. It waits for its turn, and for as long as the TV needs the Hub.
   */
  async available(episode: HubEpisode): Promise<Checked> {
    return this.#ask(false, async (stop) => {
      const limit = AbortSignal.timeout(this.#store.state.settings.checkHuntMs);
      try {
        const until = AbortSignal.any([stop, limit]);
        const said = await this.#askSurvey(episode, until);
        if (said !== 'off') return said;
        return { got: (await this.#hunt(episode, until)).got === 'video', againMs: null };
      } catch (error) {
        if (!(error instanceof NoAnswer)) throw error;
        // One that made way for the TV is asked again, whatever it gives here.
        return { got: error.problem === 'stopped' ? 'unknown' : error.problem, againMs: null };
      }
    });
  }

  /** Ends all that is under way. */
  close(): void {
    this.#closed = true;
    clearTimeout(this.#holdEnds);
    this.#waiting.length = 0;
    this.#running?.stop.abort();
  }

  // The queue

  #ask<T>(forTv: boolean, work: (stop: AbortSignal) => Promise<T>): Promise<T> {
    return new Promise((done, failed) => {
      const job: Job = {
        forTv,
        stop: new AbortController(),
        work: async (stop) => {
          try {
            const result = await work(stop);
            // A check that made way for the TV is asked again.
            if (stop.aborted && !forTv) this.#waiting.unshift(job);
            else done(result);
          } catch (error) {
            failed(error);
          }
        },
      };
      this.#waiting.push(job);
      if (forTv && this.#running && !this.#running.forTv) this.#running.stop.abort();
      this.#turn();
    });
  }

  #turn(): void {
    if (this.#running || this.#closed) return;
    const at = this.#waiting.findIndex((job) => job.forTv || !this.#held);
    if (at < 0) return;
    const [job] = this.#waiting.splice(at, 1) as [Job];
    job.stop = new AbortController();
    this.#running = job;
    void job.work(job.stop.signal).finally(() => {
      this.#running = null;
      this.#turn();
    });
  }

  // What is asked

  /** The quickest question there is, answered whatever an episode does. */
  async #greet(stop: AbortSignal): Promise<void> {
    const answer = await this.#get(new URL(this.#link()), this.#store.state.settings.aliveMs, stop);
    await answer.body?.cancel().catch(() => {});
  }

  /** What the Survey says about one episode, or that it is switched off. */
  async #askSurvey({ showId, season, episode }: HubEpisode, stop: AbortSignal): Promise<Checked | 'off'> {
    const link = this.#link();
    const url = new URL(`${base(link)}/survey/series/${showId}:${season}.json?episodes=${episode}`, link);
    const answer = await this.#fetch(url, this.#store.state.settings.listMs, stop);
    if (answer.status === 404) {
      await answer.body?.cancel().catch(() => {});
      // A link that is not known any more gives the same. Then this throws.
      await this.#greet(stop);
      this.#survey = 'missing';
      return { got: 'outdated', againMs: null };
    }
    if (answer.status !== 409) await this.#mind(answer);
    const body = await readJson(answer, SURVEY_LIMIT);
    if (stop.aborted) throw new NoAnswer('stopped');
    if (answer.status === 409 && field(body, 'survey') === 'off') {
      this.#problem = null;
      this.#survey = 'off';
      return 'off';
    }
    const episodes = field(body, 'episodes');
    if (answer.status !== 200 || typeof episodes !== 'object' || episodes === null) throw this.#silent();
    this.#survey = 'on';
    const says = field(episodes, String(episode));
    if (says === 'yes' || says === 'no') return { got: says === 'yes', againMs: null };
    const seconds = field(body, 'retryAfterS');
    const isTime = typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0;
    return { got: 'unknown', againMs: isTime ? seconds * 1000 : null };
  }

  /** An episode's list: the address of its first entry, or `null` when there is nothing to play, and its releases. */
  async #list(episode: HubEpisode, stop: AbortSignal): Promise<{ first: URL | null; listed: Listed[] }> {
    const link = this.#link();
    const path = `/stream/series/${episode.showId}:${episode.season}:${episode.episode}.json`;
    const answer = await this.#get(new URL(base(link) + path, link), this.#store.state.settings.listMs, stop);
    if (answer.status !== 200) {
      await answer.body?.cancel().catch(() => {});
      throw this.#silent();
    }
    const list = field(await readJson(answer, LIST_LIMIT), 'streams');
    if (stop.aborted) throw new NoAnswer('stopped');
    if (!Array.isArray(list)) throw this.#silent();
    const first = field(list[0], 'url');
    const url = typeof first === 'string' ? own(link, URL.parse(first, link)) : null;
    return { first: url?.pathname.endsWith('/never-plays') ? null : url, listed: list.slice(0, 500).flatMap(listedOf) };
  }

  /**
   * While it looks, the Hub sends the asker back to the entry every so often. A video that plays has an address of its
   * own (`/play/v`). Anything the entry serves itself is a video that says why nothing plays.
   */
  async #hunt(episode: HubEpisode, stop: AbortSignal): Promise<Hunt> {
    const link = this.#link();
    const { first, listed } = await this.#list(episode, stop);
    let url = first;
    if (!url) return { got: 'fail', reason: 'Codename: Kaiju has nothing to play for it.' };
    const videoPath = `${base(link)}/play/v`;
    for (let step = 0; url && step < MOST_STEPS; step++) {
      if (url.pathname === videoPath) return { got: 'video', url: url.href, listed };
      const answer = await this.#get(url, this.#store.state.settings.stepMs, stop);
      const to = answer.headers.get('location');
      await answer.body?.cancel().catch(() => {});
      if (answer.status < 300) return { got: 'fail', reason: 'Codename: Kaiju found no copy that plays.' };
      url = to === null ? null : own(link, URL.parse(to, url.href));
    }
    return { got: 'fail', reason: 'Codename: Kaiju led to no video.' };
  }

  async #get(url: URL, ms: number, stop: AbortSignal): Promise<Response> {
    const answer = await this.#fetch(url, ms, stop);
    await this.#mind(answer);
    return answer;
  }

  async #fetch(url: URL, ms: number, stop: AbortSignal): Promise<Response> {
    try {
      return await fetch(url, { redirect: 'manual', signal: AbortSignal.any([stop, AbortSignal.timeout(ms)]) });
    } catch {
      if (stop.aborted) throw new NoAnswer('stopped');
      throw this.#silent();
    }
  }

  /** Remembers how the Hub does by its answer, and throws when it is no good one. */
  async #mind(answer: Response): Promise<void> {
    this.#problem = problemOf(answer);
    if (!this.#problem) return;
    await answer.body?.cancel().catch(() => {});
    throw new NoAnswer(this.#problem);
  }

  #silent(): NoAnswer {
    this.#problem = 'away';
    return new NoAnswer('away');
  }

  #link(): string {
    const link = this.#store.state.hub.link;
    if (link === null) throw new NoAnswer('no-link');
    return link;
  }
}

function problemOf(answer: Response): 'away' | 'refused' | null {
  if ([401, 403, 404].includes(answer.status)) return 'refused';
  return answer.status >= 200 && answer.status < 400 ? null : 'away';
}

/** The release an entry is of. Its address holds the name, and its text the size. Pulse Hunt's own entry has neither. */
function listedOf(entry: unknown): Listed[] {
  const packed = URL.parse(textOf(field(entry, 'url'), 10_000), 'http://hub')?.searchParams.get('t');
  let name;
  try {
    name = textOf(field(JSON.parse(Buffer.from(packed ?? '', 'base64url').toString('utf8')), 'title'), 300);
  } catch {
    // Pulse Hunt's address, or one that is made in another way.
  }
  if (!name) return [];
  const text = textOf(`${field(entry, 'name')} ${field(entry, 'title')}`, 1000);
  const [, size, unit] = /(\d+(?:\.\d+)?) ?([KMGT])B\b/.exec(text) ?? [];
  // For a season it says a guess.
  const bytes = unit && !/\bpack\b/i.test(text) ? Number(size) * 1024 ** (' KMGT'.indexOf(unit)) : null;
  return [{ name, bytes }];
}

/** An install link as it is kept, `null` when the text is none. */
function readLink(text: string): string | null {
  const url = URL.parse(text.trim());
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password || hasEncodedPath(url.pathname)) return null;
  url.search = '';
  url.hash = '';
  const path = url.pathname.replace(/\/+$/, '');
  url.pathname = path.endsWith(MANIFEST) ? path : path + MANIFEST;
  if (!url.pathname.slice(0, -MANIFEST.length)) return null;
  return url.href;
}

/** The path all addresses of an install link start with. */
function base(link: string): string {
  return new URL(link).pathname.slice(0, -MANIFEST.length);
}

/**
 * An address the Hub named, at the link's own host, as the Hub can have another address set for itself. `null` when it
 * does not stay under the link: only what does is asked or handed to the TV.
 */
function own(link: string, named: URL | null): URL | null {
  if (
    !named ||
    !/^https?:$/.test(named.protocol) ||
    named.username ||
    named.password ||
    hasEncodedPath(named.pathname) ||
    !named.pathname.startsWith(`${base(link)}/`)
  ) {
    return null;
  }
  const url = new URL(link);
  url.pathname = named.pathname;
  url.search = named.search;
  return url;
}

function hasEncodedPath(pathname: string): boolean {
  return /%(2e|2f|5c)/i.test(pathname) || pathname.includes('\\');
}
