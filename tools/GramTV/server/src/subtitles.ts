// Finds a subtitle for a video that has none. It never makes a Fail.
import { lookup } from 'node:dns';
import type { LookupAddress, LookupOptions } from 'node:dns';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';

import { field, readBytes, readJson, textOf } from './ask.ts';
import { isOfAnother, isSameRelease, readFile, releaseOf, releasesOf } from './copy.ts';
import type { FileFacts, Release } from './copy.ts';
import { choose } from './fit.ts';
import type { Candidate, Claim } from './fit.ts';
import type { HubEpisode, HubVideo } from './hub.ts';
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
const MOST_READ = 6;
const MOST_CLAIMING = 4;
const LOCAL_TLDS = new Set(['local', 'localhost', 'arpa', 'internal', 'lan', 'home']);

export class Subtitles {
  readonly #store: Store;
  readonly #url: string;
  /** Those of the newest Plays, by `playId`. The TV loads one as it loads the episode, so they are only in memory. */
  readonly #found = new Map<string, FoundSubtitle>();

  constructor(store: Store, url: string) {
    this.#store = store;
    this.#url = url.replace(/\/+$/, '');
  }

  /** Looks for one that fits the video of a Play. It gives up when that takes too long and when anything goes wrong. */
  async find(play: HubEpisode & { playId: string }, video: HubVideo, dropped: AbortSignal): Promise<void> {
    const stop = AbortSignal.any([dropped, AbortSignal.timeout(this.#store.state.settings.subtitleMs)]);
    try {
      const found = await this.#find(play, video, stop);
      if (!found || stop.aborted) return;
      this.#found.set(play.playId, found);
      if (this.#found.size > MOST_KEPT) this.#found.delete(this.#found.keys().next().value!);
    } catch (error) {
      if (!stop.aborted) console.error(`The search for a subtitle broke off: ${(error as Error).name}`);
    }
  }

  /** The one that was found for a Play. After a restart of the server there is none. */
  of(playId: string): FoundSubtitle | null {
    return this.#found.get(playId) ?? null;
  }

  async #find(play: HubEpisode & { playId: string }, { url, listed }: HubVideo, stop: AbortSignal): Promise<FoundSubtitle | null> {
    const file = await readFile(url, this.#shortly(stop));
    const video = file ? `${file.hash} ${file.bytes}` : play.playId;
    const before = [...this.#found.values()].find((found) => found.video === video);
    if (before) return before;

    const releases = releasesOf(file, listed, play);
    const kinds = new Set(releases.map(({ kind }) => kind));
    const offers = await this.#offers(play, file, releases, stop);
    const fit = choose(await this.#read(toRead(offers, kinds), stop), file?.length ?? null, kinds);
    if (stop.aborted) return null;
    const what = fit ? `one fits, by ${BECAUSE[fit.because]}` : 'none fits';
    console.log(`Subtitles for ${play.showId} ${play.season}x${play.episode}: ${offers.length} in English, ${what}.`);
    return fit && { video, text: Buffer.from(writeSrt(fit.subtitle.lines)), hearingImpaired: fit.subtitle.hearingImpaired };
  }

  async #offers(episode: HubEpisode, file: FileFacts | null, releases: Release[], stop: AbortSignal): Promise<Offer[]> {
    const of = file ? `/videoHash=${file.hash}&videoSize=${file.bytes}` : '';
    const path = `/subtitles/series/${episode.showId}:${episode.season}:${episode.episode}${of}.json`;
    const list = field(await readJson(await fetch(this.#url + path, { redirect: 'error', signal: stop }), LIST_LIMIT), 'subtitles');
    if (!Array.isArray(list)) return [];
    return list.flatMap((from): Offer[] => {
      // Of the release it was made for, and of its own file.
      const names = ['movieReleaseName', 'subtitleFileName'].map((name) => textOf(field(from, name), 300).toLowerCase().replaceAll('_', ' '));
      if (field(from, 'lang') !== 'eng' || names.some((name) => isOfAnother(episode, name))) return [];
      const made = names.map(releaseOf);
      const isSame = releases.length > 0 && releases.every((release) => made.some((one) => isSameRelease(release, one)));
      const claim = field(from, 'm') === 'h' ? 'file' : isSame ? 'release' : null;
      const release = made.find(({ kind, group }) => kind && group) ?? made.find(({ kind }) => kind) ?? made[0]!;
      const url = this.#own(textOf(field(from, 'url'), 500));
      const saysHearingImpaired = names.some((name) => /\b(hi|sdh|cc)\b/.test(name) && !/\b(nhi|non-?hi|non-?sdh)\b/.test(name));
      return url === null ? [] : [{ url, claim, release, saysHearingImpaired }];
    });
  }

  /** An address the add-on named, when it leads to the add-on's own site: nothing else is asked on its word. */
  #own(named: string): string | null {
    const url = URL.parse(named);
    const addon = new URL(this.#url);
    if (!url || url.protocol !== addon.protocol || url.username || url.password) return null;
    if (url.host === addon.host) return url.href;
    if (isIP(addon.hostname) || url.port) return null;
    const parts = addon.hostname.split('.');
    if (parts.length < 2 || LOCAL_TLDS.has(parts.at(-1)!)) return null;
    const site = parts.slice(-2).join('.');
    return url.hostname.endsWith(`.${site}`) ? url.href : null;
  }

  /** For one step of the search, so that a step that gets no answer leaves time for the next. */
  #shortly(stop: AbortSignal): AbortSignal {
    return AbortSignal.any([stop, AbortSignal.timeout(Math.ceil(this.#store.state.settings.subtitleMs / 3))]);
  }

  async #read(offers: Offer[], stop: AbortSignal): Promise<Candidate[]> {
    const signal = this.#shortly(stop);
    const addonHost = new URL(this.#url).host;
    const read = await Promise.all(
      offers.map(async ({ url, claim, release }) => {
        try {
          let text: string | undefined;
          if (new URL(url).host === addonHost) {
            const answer = await fetch(url, { redirect: 'error', signal });
            text = answer.ok ? (await readBytes(answer, TEXT_LIMIT))?.toString('utf8') : undefined;
          } else {
            text = await readPublicText(url, TEXT_LIMIT, signal);
          }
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

/** Whether an IP literal is globally routable (never loopback, home-network private, link-local, CGNAT, or multicast). */
export function isPublicIp(ip: string): boolean {
  const bare = ip.split('%')[0]!.toLowerCase();
  const kind = isIP(bare);
  if (kind === 4) {
    const [a, b, c] = bare.split('.').map(Number) as [number, number, number, number];
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && (b === 168 || (b === 0 && c === 0))) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    return true;
  }
  if (kind === 6) {
    const groups = parseIpv6(bare);
    if (!groups) return false;
    const allZeroPrefix = groups.slice(0, 7).every((g) => g === 0);
    if (allZeroPrefix && (groups[7] === 0 || groups[7] === 1)) return false;
    if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
      const v4 = `${groups[6]! >> 8}.${groups[6]! & 0xff}.${groups[7]! >> 8}.${groups[7]! & 0xff}`;
      return isPublicIp(v4);
    }
    if (groups[0] === 0x0064 && groups[1] === 0xff9b) return false;
    if (groups[0] === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) return false;
    if ((groups[0]! & 0xfe00) === 0xfc00 || (groups[0]! & 0xffc0) === 0xfe80 || (groups[0]! & 0xff00) === 0xff00) return false;
    return true;
  }
  return false;
}

function parseIpv6(text: string): number[] | null {
  let normalized = text;
  const v4Tail = /:(\d+\.\d+\.\d+\.\d+)$/.exec(normalized);
  if (v4Tail) {
    if (isIP(v4Tail[1]!) !== 4) return null;
    const [a, b, c, d] = v4Tail[1]!.split('.').map(Number) as [number, number, number, number];
    normalized = `${normalized.slice(0, v4Tail.index)}:${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = normalized.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves[1] ? halves[1].split(':') : [];
  const missing = 8 - left.length - right.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const full = [...left, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...right];
  if (full.length !== 8) return null;
  return full.map((part) => parseInt(part, 16));
}

type Resolver = (
  hostname: string,
  options: LookupOptions & { all: true },
  callback: (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
) => void;

/** Fetches UTF-8 text from a sibling add-on host only if every resolved IP is public, refusing redirects and oversized bodies. */
export function readPublicText(
  href: string,
  limit: number,
  signal: AbortSignal,
  resolve: Resolver = lookup as Resolver,
): Promise<string | undefined> {
  const url = new URL(href);
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
  const checkedLookup = (
    host: string,
    options: LookupOptions,
    done: (error: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
  ) => {
    resolve(host, { ...options, all: true }, (error, addresses) => {
      if (error) return done(error, '');
      const list = Array.isArray(addresses) ? addresses : [];
      if (!list.length || list.some(({ address }) => !isPublicIp(address))) {
        return done(new Error('Subtitle address resolved to a non-public IP.'), '');
      }
      if (options.all) done(null, list);
      else done(null, list[0]!.address, list[0]!.family);
    });
  };
  return new Promise((finish) => {
    const req = send(url, { method: 'GET', lookup: checkedLookup as typeof lookup, signal }, (res) => {
      if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
        res.resume();
        return finish(undefined);
      }
      const parts: Buffer[] = [];
      let size = 0;
      res.on('data', (part: Buffer) => {
        size += part.length;
        if (size > limit) {
          req.destroy();
          return finish(undefined);
        }
        parts.push(part);
      });
      res.on('end', () => finish(Buffer.concat(parts).toString('utf8')));
      res.on('error', () => finish(undefined));
    });
    req.on('error', () => finish(undefined));
    req.end();
  });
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
