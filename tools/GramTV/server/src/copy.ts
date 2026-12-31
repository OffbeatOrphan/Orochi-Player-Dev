// What can be known of the copy that is played: from the two ends of its file, and from the names on the Hub's list.
import { readBytes, textOf } from './ask.ts';
import type { EpisodeNumber } from './schedule.ts';

/** An entry of the Hub's list. */
export interface Listed {
  /** As its maker named it: `Ferry.Lane.S01E01.1080p.WEB-DL.H.264-OAK`. */
  name: string;
  /** Of the whole post, `null` when it is not said or is that of a season. */
  bytes: number | null;
}

export interface FileFacts {
  /** The file as OpenSubtitles knows it. */
  hash: string;
  bytes: number;
  /** How long it plays, in milliseconds, when it says so. */
  length: number | null;
  /** What its maker wrote in it, often the release's name. */
  title: string;
}

/** What a release's name says about the timing of its video. */
export interface Release {
  kind: 'web' | 'bluray' | 'dvd' | 'tv' | null;
  group: string | null;
  /** The streaming service it comes from: each can cut an episode in its own way. */
  service: string | null;
}

/** What the OpenSubtitles hash is made of, at each end of the file. */
const END_BYTES = 64 * 1024;

const KINDS: [NonNullable<Release['kind']>, RegExp][] = [
  ['web', /\bweb ?(dl|rip)?\b/],
  ['bluray', /\b(blu ?ray|b[dr] ?rip|bd ?remux)\b/],
  ['dvd', /\bdvd/],
  ['tv', /\b([hp]dtv|tv ?rip|dsr)\b/],
];
const SERVICE = /\b(amzn|nf|hulu|dsnp|hmax|atvp|pcok|pmtp|stan|crav)\b/;
/** What stands after the group: an ending, a language, the kind of subtitle, and what posting to Usenet adds. */
const AFTER_GROUP =
  /[-. _]+(mkv|mp4|avi|srt|nhi|non-?hi|hi|sdh|cc|en|eng|english|xpost|obfuscated|scrambled|asrequested|postbot|buymore|\[[^\]]*\]|\([^)]*\))$/i;

export function releaseOf(name: string): Release {
  let bare = name.trim();
  // Keep a trailing bracketed release group like `-[MULVAcoded]` when it is a single group word.
  bare = bare.replace(/-\[([a-z\d]{2,})\]$/i, '-$1');
  while (AFTER_GROUP.test(bare)) bare = bare.replace(AFTER_GROUP, '');
  const words = wordsOf(bare);
  const kind = KINDS.find(([, pattern]) => pattern.test(words))?.[0] ?? null;
  const group = /-([a-z\d]{2,})$/i.exec(bare)?.[1]?.toLowerCase() ?? null;
  return { kind, group, service: SERVICE.exec(words)?.[1] ?? null };
}

/** The same group made both from the same kind of source, so words and voices line up. */
export function isSameRelease(a: Release, b: Release): boolean {
  const known = a.kind !== null && a.group !== null;
  return known && a.kind === b.kind && a.group === b.group && (!a.service || !b.service || a.service === b.service);
}

/** Whether a name says that it is of another episode. */
export function isOfAnother({ season, episode }: EpisodeNumber, name: string): boolean {
  const [, s, episodes] = /\bs(\d{1,2}) ?((?:-? ?e\d{1,3})+)\b/.exec(wordsOf(name)) ?? /\b(\d{1,2})x(\d{2,3})\b/.exec(wordsOf(name)) ?? [];
  if (s === undefined) return false;
  return Number(s) !== season || !episodes!.match(/\d+/g)!.map(Number).includes(episode);
}

function wordsOf(name: string): string {
  return name.toLowerCase().replace(/[-._ ]+/g, ' ');
}

/**
 * The releases the file can be. The title in the file settles it. Otherwise they are all on the list whose size does
 * not speak against it: a post is as large as its file, or up to a quarter larger with what repairs it.
 */
export function releasesOf(file: FileFacts | null, listed: Listed[], episode: EpisodeNumber): Release[] {
  const own = releaseOf(file?.title ?? '');
  if (file && own.kind && own.group && !isOfAnother(episode, file.title)) return [own];
  return listed
    .filter(({ bytes }) => !file || bytes === null || (bytes > file.bytes * 0.97 && bytes < file.bytes * 1.25))
    .map(({ name }) => releaseOf(name));
}

/** Reads the first and the last 64 KB, one after the other. `null` when the file does not give them. */
export async function readFile(url: string, stop: AbortSignal): Promise<FileFacts | null> {
  try {
    const first = await part(url, 0, stop);
    if (!first || first.of < END_BYTES * 2) return null;
    const last = await part(url, first.of - END_BYTES, stop);
    if (last?.of !== first.of) return null;
    return { hash: hashOf(first.data, last.data, first.of), bytes: first.of, ...headOf(first.data) };
  } catch {
    return null;
  }
}

async function part(url: string, from: number, stop: AbortSignal): Promise<{ data: Buffer; of: number } | null> {
  const headers = { range: `bytes=${from}-${from + END_BYTES - 1}` };
  const answer = await fetch(url, { headers, redirect: 'manual', signal: stop });
  const range = /^bytes (\d+)-\d+\/(\d+)$/.exec(answer.headers.get('content-range') ?? '');
  const total = Number(range?.[2]);
  if (answer.status !== 206 || Number(range?.[1]) !== from || !Number.isSafeInteger(total) || total < END_BYTES * 2) {
    await answer.body?.cancel();
    return null;
  }
  const data = await readBytes(answer, END_BYTES);
  return data?.length === END_BYTES ? { data, of: total } : null;
}

/** The file's size and every 8 bytes of both ends as one number, added up, of which 64 bits are kept. */
function hashOf(first: Buffer, last: Buffer, bytes: number): string {
  let sum = BigInt(bytes);
  for (const end of [first, last]) {
    for (let at = 0; at < END_BYTES; at += 8) sum += end.readBigUInt64LE(at);
  }
  return BigInt.asUintN(64, sum).toString(16).padStart(16, '0');
}

/** The length and the title in the head of a Matroska file (`.mkv`), which nearly all copies are. */
function headOf(start: Buffer): { length: number | null; title: string } {
  const head = { length: null as number | null, title: '' };
  // Skip SeekID references (`53ab84 1549a966`) inside SeekHead so we parse the real SegmentInfo element.
  for (let info = start.indexOf('1549a966', 0, 'hex'); info >= 0; info = start.indexOf('1549a966', info + 4, 'hex')) {
    if (info >= 3 && start[info - 3] === 0x53 && start[info - 2] === 0xab && start[info - 1] === 0x84) continue;
    let unit = 1_000_000;
    let ticks = 0;
    const whole = sizeAt(start, info + 4);
    if (!whole) continue;
    const end = Math.min(start.length, whole.next + whole.value);
    for (let at = whole.next; at < end; ) {
      // An element's number is as long as its first byte says, and so is its size.
      const idSpan = sizeAt(start, at);
      if (!idSpan) break;
      const id = start.toString('hex', at, idSpan.next);
      const body = sizeAt(start, idSpan.next);
      if (!body || body.next + body.value > start.length) break;
      const { value, next } = body;
      const data = start.subarray(next, next + value);
      if (id === '2ad7b1' && value > 0 && value <= 6) unit = data.readUIntBE(0, value);
      if (id === '4489' && value === 4) ticks = data.readFloatBE();
      if (id === '4489' && value === 8) ticks = data.readDoubleBE();
      if (id === '7ba9') head.title = textOf(data.toString('utf8'), 300);
      at = next + value;
    }
    const length = (ticks * unit) / 1_000_000;
    if (length > 0 && Number.isFinite(length)) head.length = length;
    if (head.length !== null || head.title) break;
  }
  return head;
}

function sizeAt(from: Buffer, at: number): { value: number; next: number } | null {
  if (at < 0 || at >= from.length) return null;
  const first = from.readUInt8(at);
  const bytes = Math.clz32(first) - 23;
  if (bytes < 1 || bytes > 8 || at + bytes > from.length) return null;
  let value = first & (0xff >> bytes);
  for (let more = 1; more < bytes; more++) value = value * 256 + from.readUInt8(at + more);
  return { value, next: at + bytes };
}
