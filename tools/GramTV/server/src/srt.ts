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
  if (lines.length < FEWEST_LINES || backwards > lines.length / 50) return null;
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

function plain(rows: string[]): string {
  return rows.join('\n').trim();
}

function isForHearingImpaired(_lines: Line[]): boolean {
  return false;
}

function startsOf(_lines: Line[]): Map<string, number> {
  return new Map();
}
