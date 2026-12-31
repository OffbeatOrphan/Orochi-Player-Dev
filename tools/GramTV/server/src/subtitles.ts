// Finds a subtitle for a video that has none, and keeps it for as long as its Play is kept. It never makes a Fail.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { field, readBytes, readJson, textOf } from './ask.ts';
import { readFile } from './copy.ts';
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
  /** Made for this very file. */
  exact: boolean;
}

const LIST_LIMIT = 4 * 1024 * 1024;
const TEXT_LIMIT = 1024 * 1024;
const MOST_READ = 6;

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
      const offers = await this.#offers(play, file, stop);
      const read = await this.#read(offers.filter((offer) => offer.exact).slice(0, MOST_READ), stop);
      const chosen = read[0];
      if (!chosen || stop.aborted) return null;
      return this.#keep(name, chosen);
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

  async #offers(episode: HubEpisode, file: { hash: string; bytes: number } | null, stop: AbortSignal): Promise<Offer[]> {
    const of = file ? `/videoHash=${file.hash}&videoSize=${file.bytes}` : '';
    const path = `/subtitles/series/${episode.showId}:${episode.season}:${episode.episode}${of}.json`;
    const list = field(await readJson(await fetch(this.#url + path, { signal: stop }), LIST_LIMIT), 'subtitles');
    if (!Array.isArray(list)) return [];
    return list
      .filter((from) => field(from, 'lang') === 'eng')
      .map((from) => ({ url: textOf(field(from, 'url'), 500), exact: field(from, 'm') === 'h' }));
  }

  async #read(offers: Offer[], stop: AbortSignal): Promise<Subtitle[]> {
    const read = await Promise.all(
      offers.map(async ({ url }) => {
        const data = await readBytes(await fetch(url, { signal: stop }), TEXT_LIMIT);
        return data ? readSrt(data.toString('utf8')) : null;
      }),
    );
    return read.filter((subtitle) => subtitle !== null);
  }
}
