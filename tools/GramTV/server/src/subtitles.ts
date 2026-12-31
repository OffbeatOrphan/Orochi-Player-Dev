// Finds a subtitle for a video that has none, and keeps it for as long as its Play is kept. It never makes a Fail.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { field, readBytes, readJson, textOf } from './ask.ts';
import { isOfAnother, isSameRelease, readFile, releaseOf, releasesOf } from './copy.ts';
import type { FileFacts, Release } from './copy.ts';
import { choose } from './fit.ts';
import type { Candidate, Claim } from './fit.ts';
import type { HubEpisode, HubVideo } from './hub.ts';
import { readSrt, writeSrt } from './srt.ts';
import type { Subtitle } from './srt.ts';
import type { Store } from './store.ts';

/** The add-on that Stremio uses. It needs no key. */
export const OPENSUBTITLES = 'https://opensubtitles-v3.strem.io';

/** A subtitle that was found for a Play. */
export interface KeptSubtitle {
  /** The name of its file, from the hash of the video or from the Play. */
  file: string;
  hearingImpaired: boolean;
}

/** One that the add-on names. */
interface Offer {
  url: string;
  claim: Claim | null;
  release: Release;
}

const LIST_LIMIT = 4 * 1024 * 1024;
const TEXT_LIMIT = 1024 * 1024;
const MOST_READ = 6;
const MOST_CLAIMING = 4;

export class Subtitles {
  readonly #store: Store;
  readonly #folder: string;
  readonly #url: string;

  constructor(store: Store, folder: string, url: string) {
    this.#store = store;
    this.#folder = join(folder, 'subtitles');
    this.#url = url.replace(/\/+$/, '');
  }

  /** Finds one that fits the video. `null` when there is none, when it takes too long, and when anything goes wrong. */
  async find(play: HubEpisode & { playId: string }, video: HubVideo, dropped: AbortSignal): Promise<KeptSubtitle | null> {
    const stop = AbortSignal.any([dropped, AbortSignal.timeout(this.#store.state.settings.subtitleMs)]);
    try {
      const file = await readFile(video.url, stop);
      const name = `${file ? `${file.hash}-${file.bytes}` : play.playId}.srt`;
      const releases = releasesOf(file, video.listed, play);
      const offers = await this.#offers(play, file, releases, stop);
      const kinds = new Set(releases.map(({ kind }) => kind));
      const chosen = choose(await this.#read(toRead(offers, kinds), stop), file?.length ?? null, kinds);
      return chosen && !stop.aborted ? this.#keep(name, chosen.subtitle) : null;
    } catch (error) {
      if (!stop.aborted) console.error(`A subtitle could not be found: ${(error as Error).name}`);
      return null;
    }
  }

  /** The text of a Play's subtitle, `null` when it has none. */
  text(playId: string): Buffer | null {
    const kept = this.#store.state.playback.plays.find((play) => play.playId === playId)?.subtitle;
    if (!kept) return null;
    try {
      return readFileSync(join(this.#folder, kept.file));
    } catch {
      return null;
    }
  }

  #keep(file: string, { lines, hearingImpaired }: Subtitle): KeptSubtitle {
    mkdirSync(this.#folder, { recursive: true, mode: 0o700 });
    writeFileSync(join(this.#folder, file), writeSrt(lines));
    return { file, hearingImpaired };
  }

  async #offers(episode: HubEpisode, file: FileFacts | null, releases: Release[], stop: AbortSignal): Promise<Offer[]> {
    const of = file ? `/videoHash=${file.hash}&videoSize=${file.bytes}` : '';
    const path = `/subtitles/series/${episode.showId}:${episode.season}:${episode.episode}${of}.json`;
    const list = field(await readJson(await fetch(this.#url + path, { signal: stop }), LIST_LIMIT), 'subtitles');
    if (!Array.isArray(list)) return [];
    return list.flatMap((from): Offer[] => {
      // Of the release it was made for, and of its own file.
      const names = ['movieReleaseName', 'subtitleFileName'].map((name) => textOf(field(from, name), 300));
      if (field(from, 'lang') !== 'eng' || names.some((name) => isOfAnother(episode, name))) return [];
      const made = names.map(releaseOf);
      const isSame = releases.length > 0 && releases.every((release) => made.some((one) => isSameRelease(release, one)));
      const claim = field(from, 'm') === 'h' ? 'file' : isSame ? 'release' : null;
      const release = made.find(({ kind, group }) => kind && group) ?? made.find(({ kind }) => kind) ?? made[0]!;
      return [{ url: textOf(field(from, 'url'), 500), claim, release }];
    });
  }

  async #read(offers: Offer[], stop: AbortSignal): Promise<Candidate[]> {
    const read = await Promise.all(
      offers.map(async ({ url, claim, release }) => {
        const data = await readBytes(await fetch(url, { signal: stop }), TEXT_LIMIT);
        const subtitle = data ? readSrt(data.toString('utf8')) : null;
        return subtitle && { subtitle, claim, release };
      }),
    );
    return read.filter((candidate) => candidate !== null);
  }
}

/** The few that are worth reading: those with a claim, and others to hold them against, each from another group first. */
function toRead(offers: Offer[], kinds: Set<Release['kind']>): Offer[] {
  const claiming = offers.filter(({ claim }) => claim).sort((a, b) => Number(b.claim === 'file') - Number(a.claim === 'file'));
  const seen = new Set<string | null>([null]);
  const others = offers
    .filter(({ claim }) => !claim)
    .map((offer) => {
      const isNew = !seen.has(offer.release.group);
      seen.add(offer.release.group);
      return { offer, worth: (kinds.has(offer.release.kind) ? 2 : 0) + (isNew ? 1 : 0) };
    })
    .sort((a, b) => b.worth - a.worth)
    .map(({ offer }) => offer);
  return [...claiming.slice(0, MOST_CLAIMING), ...others].slice(0, MOST_READ);
}
