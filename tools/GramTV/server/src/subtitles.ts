// Finds a subtitle for a video that has none. It never makes a Fail.
import { field, textOf } from './ask.ts';
import { isOfAnother, isSameRelease, readFile, releaseOf, releasesOf } from './copy.ts';
import type { FileFacts, Release } from './copy.ts';
import { choose } from './fit.ts';
import type { Candidate, Claim } from './fit.ts';
import type { HubEpisode, HubVideo } from './hub.ts';
import { readSiteJson, readSiteText, sameSiteUrl } from './site.ts';
import type { SiteOptions } from './site.ts';
import { readSrt, writeSrt } from './srt.ts';
import type { Store } from './store.ts';

/** The add-on that Stremio uses. It needs no key. */
export const OPENSUBTITLES = 'https://opensubtitles-v3.strem.io';

/** What the TV gets. */
export interface FoundSubtitle {
  /** The video it was found for, by its hash, or by its Play when that is not known. */
  video: string;
  text: Buffer;
  hearingImpaired: boolean;
}

/** One that the add-on names. */
interface Offer {
  url: string;
  claim: Claim | null;
  release: Release;
  /** Its name says that it is for the hearing impaired. Whether it is, its text shows. */
  saysHearingImpaired: boolean;
}

const BECAUSE = { file: 'its file', release: 'its release', agreement: 'several that agree' };
const MOST_KEPT = 10;
const LIST_LIMIT = 4 * 1024 * 1024;
const TEXT_LIMIT = 1024 * 1024;
const MOST_READ = 10;
const MOST_CLAIMING = 4;

export class Subtitles {
  readonly #store: Store;
  readonly #url: string;
  readonly #base: URL;
  readonly #site?: SiteOptions;
  /** Those of the newest Plays, by `playId`. They are only in memory: after a restart, playback looks up the one it needs. */
  readonly #found = new Map<string, FoundSubtitle>();

  constructor(store: Store, url: string, site?: SiteOptions) {
    this.#store = store;
    this.#url = url.replace(/\/+$/, '');
    this.#base = new URL(this.#url);
    this.#site = site;
  }

  /** Looks for one that fits the video of a Play. Uses up to `budgetMs` (at least `subtitleMs`, at most 30s) when preparing ahead. */
  async find(
    play: HubEpisode & { playId: string },
    video: HubVideo,
    dropped: AbortSignal,
    budgetMs = this.#store.state.settings.subtitleMs,
  ): Promise<void> {
    const limit = Math.max(this.#store.state.settings.subtitleMs, Math.min(budgetMs, 30_000));
    const stop = AbortSignal.any([dropped, AbortSignal.timeout(limit)]);
    try {
      const found = await this.#find(play, video, stop, limit);
      if (!found || stop.aborted) return;
      this.#found.set(play.playId, found);
      if (this.#found.size > MOST_KEPT) this.#found.delete(this.#found.keys().next().value!);
    } catch (error) {
      if (!stop.aborted) console.error(`The search for a subtitle broke off: ${(error as Error).name}`);
    }
  }

  /** The one that was found for a Play. */
  of(playId: string): FoundSubtitle | null {
    return this.#found.get(playId) ?? null;
  }

  async #find(play: HubEpisode & { playId: string }, { url, listed }: HubVideo, stop: AbortSignal, limit: number): Promise<FoundSubtitle | null> {
    const file = await readFile(url, this.#shortly(stop, limit));
    const video = file ? `${file.hash} ${file.bytes}` : play.playId;
    const before = [...this.#found.values()].find((found) => found.video === video);
    if (before) return before;

    const releases = releasesOf(file, listed, play);
    const kinds = dominantKinds(releases);
    const offers = await this.#offers(play, file, releases, stop);
    const fit = choose(await this.#read(toRead(offers, kinds), stop, limit), file?.length ?? null, kinds);
    if (stop.aborted) return null;
    const what = fit ? `one fits, by ${BECAUSE[fit.because]}` : 'none fits';
    console.log(`Subtitles for ${play.showId} ${play.season}x${play.episode}: ${offers.length} in English, ${what}.`);
    return fit && { video, text: Buffer.from(writeSrt(fit.subtitle.lines)), hearingImpaired: fit.subtitle.hearingImpaired };
  }

  async #offers(episode: HubEpisode, file: FileFacts | null, releases: Release[], stop: AbortSignal): Promise<Offer[]> {
    const of = file ? `/videoHash=${file.hash}&videoSize=${file.bytes}` : '';
    const path = `/subtitles/series/${episode.showId}:${episode.season}:${episode.episode}${of}.json`;
    const list = field(await readSiteJson(this.#base, this.#url + path, LIST_LIMIT, stop, this.#site), 'subtitles');
    if (!Array.isArray(list)) return [];
    return list.flatMap((from): Offer[] => {
      // Of the release it was made for, and of its own file.
      const names = ['movieReleaseName', 'subtitleFileName'].map((name) => textOf(field(from, name), 300).toLowerCase().replaceAll('_', ' '));
      if (field(from, 'lang') !== 'eng' || names.some((name) => isOfAnother(episode, name))) return [];
      const made = names.map(releaseOf);
      const isSame = releases.length > 0 && releases.every((release) => made.some((one) => isSameRelease(release, one)));
      const claim = field(from, 'm') === 'h' ? 'file' : isSame ? 'release' : null;
      const release = made.find(({ kind, group }) => kind && group) ?? made.find(({ kind }) => kind) ?? made[0]!;
      const url = sameSiteUrl(this.#base, textOf(field(from, 'url'), 500));
      const saysHearingImpaired = names.some((name) => /\b(hi|sdh|cc)\b/.test(name) && !/\b(nhi|non-?hi|non-?sdh)\b/.test(name));
      return url === null ? [] : [{ url, claim, release, saysHearingImpaired }];
    });
  }

  /** For one step of the search, so that a step that gets no answer leaves time for the next. */
  #shortly(stop: AbortSignal, limit: number): AbortSignal {
    return AbortSignal.any([stop, AbortSignal.timeout(Math.ceil(limit / 3))]);
  }

  async #read(offers: Offer[], stop: AbortSignal, limit: number): Promise<Candidate[]> {
    const signal = this.#shortly(stop, limit);
    const read = await Promise.all(
      offers.map(async ({ url, claim, release }) => {
        try {
          const text = await readSiteText(this.#base, url, TEXT_LIMIT, signal, this.#site);
          const subtitle = text === undefined ? null : readSrt(text);
          return subtitle && { subtitle, claim, release };
        } catch {
          return null;
        }
      }),
    );
    return read.filter((candidate) => candidate !== null);
  }
}

/** Known release kinds of the file. Drops null kinds, and picks a clear majority (>= 75%) over stray outliers. */
function dominantKinds(releases: Release[]): Set<Release['kind']> {
  const counts = new Map<NonNullable<Release['kind']>, number>();
  let total = 0;
  for (const { kind } of releases) {
    if (kind === null) continue;
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
    total++;
  }
  for (const [kind, count] of counts) {
    if (count * 4 >= total * 3) return new Set([kind]);
  }
  return new Set(counts.keys());
}

/** The few that are worth reading: those with a claim, and others to hold them against, each from another group first. */
function toRead(offers: Offer[], kinds: Set<Release['kind']>): Offer[] {
  const worthOf = ({ claim, saysHearingImpaired }: Offer) => (claim === 'file' ? 2 : 0) + (saysHearingImpaired ? 1 : 0);
  const claiming = offers.filter(({ claim }) => claim).sort((a, b) => worthOf(b) - worthOf(a));
  const seen = new Set<string | null>([null]);
  const others = offers
    .filter(({ claim }) => !claim)
    .map((offer) => {
      const isNew = !seen.has(offer.release.group);
      seen.add(offer.release.group);
      return { offer, worth: (kinds.has(offer.release.kind) ? 4 : 0) + (isNew ? 2 : 0) + (offer.saysHearingImpaired ? 1 : 0) };
    })
    .sort((a, b) => b.worth - a.worth)
    .map(({ offer }) => offer);
  return [...claiming.slice(0, MOST_CLAIMING), ...others].slice(0, MOST_READ);
}
