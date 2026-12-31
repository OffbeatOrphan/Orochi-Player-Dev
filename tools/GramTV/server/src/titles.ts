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
  /** The usual length of an episode. */
  minutes: number;
  /** First to last, without specials and without those that were not shown yet. */
  episodes: Episode[];
  /** When this list was fetched. */
  fetchedAt: number;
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
const USUAL_MINUTES = 30;
const HOUR = 60 * 60_000;
const OLD_AFTER = 7 * 24 * HOUR;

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
  /** When each show's list was last asked for to make it new. */
  readonly #renewedAt = new Map<string, number>();

  constructor(store: Store, clock: Clock, url: string, site?: SiteOptions) {
    this.#store = store;
    this.#clock = clock;
    this.#url = url.replace(/\/+$/, '');
    this.#base = new URL(this.#url);
    this.#site = site;
  }

  async search(words: string): Promise<Found[]> {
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
    return this.#store.state.shows[id] ?? this.#fetch(id);
  }

  /** Makes the kept list of a show new in the background once it is a week old. While that fails, the old one stays. */
  renew(id: string): void {
    const now = this.#clock.now();
    const kept = this.#store.state.shows[id];
    if (!kept || now - kept.fetchedAt < OLD_AFTER || now - (this.#renewedAt.get(id) ?? 0) < HOUR) return;
    this.#renewedAt.set(id, now);
    this.#fetch(id)
      .then((show) => show && this.#store.note((state: State) => (state.shows[id] = show)))
      .catch(() => console.log(`The episode list of ${id} could not be made new. The old one stays.`));
  }

  async #fetch(id: string): Promise<Show | null> {
    const meta = field(await this.#ask(`/meta/series/${id}.json`), 'meta');
    const name = nameOf(meta);
    const episodes = this.#episodes(field(meta, 'videos'));
    if (!name || !episodes.length) return null;
    return { name, year: yearOf(meta), minutes: minutesOf(field(meta, 'runtime')), episodes, fetchedAt: this.#clock.now() };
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
function minutesOf(runtime: unknown): number {
  const [, hours = 0, minutes = 0] = /^(?:(\d+) ?h)? ?(?:(\d+) ?min)?/.exec(textOf(runtime, 20)) ?? [];
  const total = Number(hours) * 60 + Number(minutes);
  return total > 0 && total < 1000 ? total : USUAL_MINUTES;
}
