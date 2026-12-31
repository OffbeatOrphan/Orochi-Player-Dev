// Subtitles as text. They are written by strangers: what is read here is only lines with their times, never a page or a path.

export interface Line {
  /** In milliseconds. */
  start: number;
  end: number;
  text: string;
}

export interface Subtitle {
  lines: Line[];
  /** With sounds in brackets and speakers' names. */
  hearingImpaired: boolean;
  /** When each text starts that is long enough to know it by and comes only once. */
  starts: Map<string, number>;
}

/** Fewer lines than any whole episode has: signs only, or an advertisement in place of the subtitle. */
const FEWEST_LINES = 30;
const ADVERTISEMENT = new RegExp(
  [
    /\b(subtitles?|subs|captions?|captioned|captioning|transcripts?|synced|sync|synchroni[sz]ed|resync(ed)?)\b[ ,&+\w]{0,40}\bby\b/,
    /https?:|\bwww\.|\b[a-z\d-]+\.(com|org|net|info|tv|io)\b/,
    /\b(opensubtitles|addic7ed|subscene|advertise your product|become vip member)\b/,
  ]
    .map((pattern) => pattern.source)
    .join('|'),
  'i',
);
const SOUND = /[[(][^\])]*[\])]/;
/** `MRS. OAK:` */
const SPEAKER = /^(- ?)?[A-Z][A-Z .'’]+:/m;
const SOUNDS = new RegExp(SOUND, 'g');
const SPEAKERS = new RegExp(SPEAKER, 'gm');
const TIMES = /^\s*(\d{1,2}):(\d\d):(\d\d)[,.](\d{3})\s*-->\s*(\d{1,2}):(\d\d):(\d\d)[,.](\d{3})/;

/** The subtitle in a text, without what is no speech or sound, or `null` when it is none that can be used. */
export function readSrt(text: string): Subtitle | null {
  const lines: Line[] = [];
  let backwards = 0;
  for (const block of text.replace(/\r\n?/g, '\n').split(/\n\s*\n/)) {
    const rows = block.split('\n');
    const at = rows.findIndex((row) => TIMES.test(row));
    if (at < 0) continue;
    const [start, end] = timesOf(rows[at]!);
    const said = plain(rows.slice(at + 1));
    if (!said || end <= start) continue;
    if (start < (lines.at(-1)?.start ?? 0)) backwards++;
    lines.push({ start, end, text: said });
  }
  // A few lines out of place are a slip. More are no subtitle of one video.
  if (lines.length < FEWEST_LINES || backwards > lines.length / 50 || !isEnglish(lines)) return null;
  lines.sort((a, b) => a.start - b.start);
  return { lines, hearingImpaired: isForHearingImpaired(lines), starts: startsOf(lines) };
}

export function writeSrt(lines: Line[]): string {
  return lines.map(({ start, end, text }, at) => `${at + 1}\n${time(start)} --> ${time(end)}\n${text}\n`).join('\n');
}

function timesOf(row: string): [number, number] {
  const [h1, m1, s1, ms1, h2, m2, s2, ms2] = TIMES.exec(row)!.slice(1).map(Number) as [number, number, number, number, number, number, number, number];
  return [((h1 * 60 + m1) * 60 + s1) * 1000 + ms1, ((h2 * 60 + m2) * 60 + s2) * 1000 + ms2];
}

function time(ms: number): string {
  return new Date(ms).toISOString().slice(11, 23).replace('.', ',');
}

/** A block's text without formatting, empty when the block is an advertisement. */
function plain(rows: string[]): string {
  const text = rows
    .map((row) => row.replace(/<[^>]*>|\{[^}]*\}|[<>\p{Cc}\p{Cf}]/gu, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
  return ADVERTISEMENT.test(text) ? '' : text;
}

/** Each of these stands many times in a subtitle for the hearing impaired, and next to never in another one. */
function isForHearingImpaired(lines: Line[]): boolean {
  const marked = lines.filter(({ text }) => SOUND.test(text) || SPEAKER.test(text)).length;
  return marked >= Math.max(5, lines.length / 50);
}

function isEnglish(lines: Line[]): boolean {
  return lines.filter(({ text }) => /\b(the|you|and|it|that|what)\b/i.test(text)).length > lines.length / 5;
}

function startsOf(lines: Line[]): Map<string, number> {
  const starts = new Map<string, number>();
  const twice = new Set<string>();
  for (const { start, text } of lines) {
    const words = text.replace(SOUNDS, '').replace(SPEAKERS, '').toLowerCase().replace(/[^a-z\d]/g, '');
    if (words.length < 8) continue;
    if (starts.has(words)) twice.add(words);
    starts.set(words, start);
  }
  for (const words of twice) starts.delete(words);
  return starts;
}
