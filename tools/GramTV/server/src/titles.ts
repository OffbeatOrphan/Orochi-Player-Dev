// Shows by name, and their episodes. They come from Cinemeta, which needs no key and counts episodes as the Hub does.
import { field, textOf } from './ask.ts';
import type { Clock } from './clock.ts';
import { order } from './schedule.ts';
import type { EpisodeNumber } from './schedule.ts';
import { readSiteJson } from './site.ts';
import type { SiteOptions } from './site.ts';
import type { State, Store } from './store.ts';

export interface Episode extends EpisodeNumber {
  title: string;
}

export interface Show {
  name: string;
  /** `1991` or `1991–1999`: many old shows share a name. Can be empty. */
  year: string;
  /** The usual length of an episode, `null` when the site does not say it: some are garbled there, as `50S min`. */
  minutes: number | null;
  /** For one without: how long the last episode was that the TV played. */
  played: number | null;
  /** The seasons that are never played, looked for or locked in. */
  skipped: number[];
  /** When each episode was on last, by `1:2`, as a date. */
  seen: Record<string, string>;
  /** First to last, without specials and without those that were not shown yet. */
  episodes: Episode[];
  /** When this list was fetched. */
  fetchedAt: number;
}

/** What the page of a show tells besides: texts of the site, only cut to length. They are not kept in the state. */
export interface About {
  text: string;
  /** By `1:2`. A date or a text that the site does not have is empty. */
  episodes: Map<string, { date: string; text: string }>;
}

export interface Found {
  id: string;
  name: string;
  year: string;
}

export const CINEMETA = 'https://v3-cinemeta.strem.io';

const ASK_MS = 15_000;
const LIMIT = 16 * 1024 * 1024;
const MOST_FOUND = 25;
const MOST_MINUTES = 600;
const HOUR = 60 * 60_000;
const OLD_AFTER = 7 * 24 * HOUR;
/** The newest answers that are kept in memory for an hour: searches, and shows that nobody put on yet. */
const MOST_KEPT = 200;
const MOST_ABOUTS = 10;
/** So much of a text from the site is shown. */
const ABOUT_LETTERS = 800;
const EPISODE_LETTERS = 300;

/** The site with the shows did not answer. */
export class TitlesAway extends Error {}

export function isShowId(text: unknown): text is string {
  return typeof text === 'string' && /^tt\d{5,12}$/.test(text);
}

export class Titles {
  readonly #store: Store;
  readonly #clock: Clock;
  readonly #url: string;
  readonly #base: URL;
  readonly #site?: SiteOptions;
  readonly #searches = new Recent<Found[]>(MOST_KEPT);
  readonly #shows = new Recent<Show | null>(MOST_KEPT);
  readonly #abouts = new Recent<About>(MOST_ABOUTS);
  /** When each show's list was last asked for to make it new. */
  readonly #renewedAt = new Map<string, number>();

  constructor(store: Store, clock: Clock, url: string, site?: SiteOptions) {
    this.#store = store;
    this.#clock = clock;
    this.#url = url.replace(/\/+$/, '');
    this.#base = new URL(this.#url);
    this.#site = site;
  }

  /** Asks the site only when the same words were not searched just before: the page searches while somebody types. */
  search(words: string): Promise<Found[]> {
    const asked = words.toLowerCase();
    return this.#searches.get(asked, this.#clock.now(), () => this.#search(asked));
  }

  async #search(words: string): Promise<Found[]> {
    const answer = await this.#ask(`/catalog/series/top/search=${encodeURIComponent(words)}.json`);
    const metas = field(answer, 'metas');
    if (!Array.isArray(metas)) return [];
    return metas
      .map((meta) => ({ id: field(meta, 'id'), name: nameOf(meta), year: yearOf(meta) }))
      .filter((show): show is Found => isShowId(show.id) && show.name !== '')
      .slice(0, MOST_FOUND);
  }

  /** A show with its episodes: the one that is kept, or else a fresh one. `null` when there is none, or it has no episodes. */
  async show(id: string): Promise<Show | null> {
    return this.#store.state.shows[id] ?? this.#shows.get(id, this.#clock.now(), () => this.#fetch(id));
  }

  /** Makes the kept list of a show new in the background once it is a week old. While that fails, the old one stays. */
  renew(id: string): void {
    const now = this.#clock.now();
    const kept = this.#store.state.shows[id];
    if (!kept || now - kept.fetchedAt < OLD_AFTER || now - (this.#renewedAt.get(id) ?? 0) < HOUR) return;
    this.#renewedAt.set(id, now);
    this.#fetch(id)
      .then((show) => show && this.#store.note((state: State) => (state.shows[id] = { ...show, ...ownOf(state.shows[id]) })))
      .catch(() => console.log(`The episode list of ${id} could not be made new. The old one stays.`));
  }

  /** What a show and its episodes are about, asked for when somebody opens its page. */
  about(id: string): Promise<About> {
    return this.#abouts.get(id, this.#clock.now(), async () => {
      const meta = field(await this.#ask(`/meta/series/${id}.json`), 'meta');
      const episodes: About['episodes'] = new Map();
      const videos = field(meta, 'videos');
      for (const video of Array.isArray(videos) ? videos : []) {
        const [season, episode] = [field(video, 'season'), field(video, 'episode')];
        if (!isCount(season) || !isCount(episode)) continue;
        const released = Date.parse(String(field(video, 'released') ?? ''));
        const text = textOf(field(video, 'overview'), EPISODE_LETTERS) || textOf(field(video, 'description'), EPISODE_LETTERS);
        episodes.set(`${season}:${episode}`, { date: Number.isNaN(released) ? '' : new Date(released).toISOString().slice(0, 10), text });
      }
      return { text: textOf(field(meta, 'description'), ABOUT_LETTERS), episodes };
    });
  }

  /** An episode of a show played, and the TV told how long it is. */
  learn(id: string, ms: number): void {
    const minutes = Math.round(ms / 60_000);
    const show = this.#store.state.shows[id];
    if (!show || show.minutes !== null || show.played === minutes || minutes < 1 || minutes > MOST_MINUTES) return;
    this.#store.note((state: State) => {
      if (state.shows[id]) state.shows[id]!.played = minutes;
    });
  }

  async #fetch(id: string): Promise<Show | null> {
    const meta = field(await this.#ask(`/meta/series/${id}.json`), 'meta');
    const name = nameOf(meta);
    const episodes = this.#episodes(field(meta, 'videos'));
    if (!name || !episodes.length) return null;
    return { name, year: yearOf(meta), minutes: minutesOf(field(meta, 'runtime')), played: null, skipped: [], seen: {}, episodes, fetchedAt: this.#clock.now() };
  }

  #episodes(videos: unknown): Episode[] {
    const found = new Map<string, Episode>();
    for (const video of Array.isArray(videos) ? videos : []) {
      const [season, episode] = [field(video, 'season'), field(video, 'episode')];
      if (!isCount(season) || !isCount(episode)) continue;
      // Old shows often have no date.
      const released = Date.parse(String(field(video, 'released') ?? ''));
      if (released > this.#clock.now()) continue;
      found.set(`${season}:${episode}`, { season, episode, title: nameOf(video) });
    }
    return [...found.values()].sort(order);
  }

  async #ask(path: string): Promise<unknown> {
    const body = await readSiteJson(this.#base, this.#url + path, LIMIT, AbortSignal.timeout(ASK_MS), this.#site);
    if (body === undefined) throw new TitlesAway();
    return body;
  }
}

/** What of a show is from this home, and stays when its list is made new. */
function ownOf(show: Show | undefined): Pick<Show, 'played' | 'skipped' | 'seen'> {
  return { played: show?.played ?? null, skipped: show?.skipped ?? [], seen: show?.seen ?? {} };
}

/** Answers of the last hour. One that failed is not kept. */
class Recent<T> {
  readonly #most: number;
  constructor(most: number) {
    this.#most = most;
  }

  readonly #kept = new Map<string, { at: number; answer: Promise<T> }>();

  get(name: string, now: number, ask: () => Promise<T>): Promise<T> {
    const kept = this.#kept.get(name);
    if (kept && now - kept.at < HOUR) return kept.answer;
    const entry = { at: now, answer: ask() };
    entry.answer.catch(() => this.#kept.get(name) === entry && this.#kept.delete(name));
    this.#kept.delete(name);
    this.#kept.set(name, entry);
    if (this.#kept.size > this.#most) this.#kept.delete(this.#kept.keys().next().value!);
    return entry.answer;
  }
}

/** Seasons and episodes count from 1: season 0 holds the specials. */
export function isCount(number: unknown): number is number {
  return Number.isInteger(number) && (number as number) >= 1 && (number as number) < 100_000;
}

function nameOf(from: unknown): string {
  return textOf(field(from, 'name'), 200);
}

function yearOf(meta: unknown): string {
  return textOf(field(meta, 'releaseInfo'), 20);
}

/** From `22 min` or `1h 5min`. */
function minutesOf(runtime: unknown): number | null {
  const [, hours = 0, minutes = 0] = /^(?:(\d+) ?h)? ?(?:(\d+) ?min)?$/.exec(textOf(runtime, 20)) ?? [];
  const total = Number(hours) * 60 + Number(minutes);
  return total > 0 && total <= MOST_MINUTES ? total : null;
}
