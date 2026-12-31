// Which subtitle fits the copy that is played, if any. Words at the wrong time are worse than none, so one is only
// chosen when something shows that it fits, and nothing speaks against it.
import type { Release } from './copy.ts';
import type { Subtitle } from './srt.ts';

/** What shows by itself that a subtitle fits: made for this very file, or for the same release. */
export type Claim = 'file' | 'release';

export interface Candidate {
  subtitle: Subtitle;
  claim: Claim | null;
  /** What it was made for, by its name. */
  release: Release;
}

export type Fit = { subtitle: Subtitle; because: Claim | 'agreement' };

/** How two subtitles compare: with the same words at the same times, at other times, or with other words. */
type Relation = 'same' | 'other times' | 'other words';

/** So many made by different groups have to agree when none has a claim. */
const FEWEST_AGREEING = 3;
/** A person does not notice less than this. */
const SAME_MS = 500;
const NEARLY_MS = 1000;

/** `kinds` are those the copy can be, none when that is not known. */
export function choose(all: Candidate[], length: number | null, kinds: Set<Release['kind']>): Fit | null {
  const usable = all.filter(({ subtitle }) => fitsLength(subtitle, length, 0.7));
  for (const claim of ['file', 'release'] as const) {
    const claiming = usable.filter((one) => one.claim === claim && !isAlone(one, usable) && !isContradicted(one, usable));
    const subtitle = best(claiming, usable);
    if (subtitle) return { subtitle, because: claim };
  }
  if (length === null) return null;
  const alike = usable.filter(({ subtitle, release }) => kinds.has(release.kind) && fitsLength(subtitle, length, 0.9));
  const subtitle = agreed(alike, kinds);
  return subtitle && { subtitle, because: 'agreement' };
}

/** Its last line is not after the end of the video, and not long before it. */
function fitsLength({ lines }: Subtitle, length: number | null, least: number): boolean {
  const last = lines.at(-1)!.start;
  return length === null || (last <= length && last >= length * least);
}

/** Whether it shares its words with none of at least 2 others: it is of another episode. */
function isAlone(one: Candidate, all: Candidate[]): boolean {
  const others = all.filter((other) => other !== one);
  return others.length >= 2 && others.every((other) => compare(one.subtitle, other.subtitle) === 'other words');
}

/** Whether 2 other groups agree on how this kind of copy runs, and a name alone says that this one is right. */
function isContradicted(one: Candidate, all: Candidate[]): boolean {
  if (one.claim !== 'release') return false;
  const against = all.filter(
    ({ subtitle, claim, release }) =>
      !claim && release.kind === one.release.kind && release.group && compare(one.subtitle, subtitle) === 'other times',
  );
  return against.some((a) => friends(a, against).some((b) => a.release.group !== b.release.group && !hasSameTimes(a.subtitle, b.subtitle)));
}

/** Of those with the same claim: the times most of them have, then most of all. `null` when they stay divided. */
function best(claiming: Candidate[], all: Candidate[]): Subtitle | null {
  const backed = claiming
    .map((one) => ({ one, by: friends(one, claiming).length * 100 + friends(one, all).length }))
    .sort((a, b) => b.by - a.by);
  const [top] = backed;
  if (!top) return null;
  const isDivided = backed.some(({ one, by }) => by === top.by && one !== top.one && compare(one.subtitle, top.one.subtitle) !== 'same');
  return isDivided ? null : preferred([top.one, ...friends(top.one, claiming)]);
}

/** A clear majority (at least 3 independent groups and at least 3-to-1 over any other timing) covering the file's kinds. */
function agreed(alike: Candidate[], kinds: Set<Release['kind']>): Subtitle | null {
  if (!kinds.size) return null;
  for (const one of alike) {
    const together = [one, ...friends(one, alike)];
    const dissenting = alike.filter((other) => !together.includes(other) && compare(one.subtitle, other.subtitle) === 'other times');
    if (together.length < dissenting.length * 3) continue;
    const makers = new Map<string, Candidate>();
    for (const each of together) {
      const { group } = each.release;
      // A text that was only put under another name says nothing new.
      const isNew = ![...makers.values()].some((other) => hasSameTimes(each.subtitle, other.subtitle));
      if (group && !makers.has(group) && isNew) makers.set(group, each);
    }
    const covered = new Set(together.map(({ release }) => release.kind));
    if (makers.size >= FEWEST_AGREEING && together.length > alike.length / 2 && [...kinds].every((kind) => covered.has(kind))) return preferred(together);
  }
  return null;
}

function friends(one: Candidate, among: Candidate[]): Candidate[] {
  return among.filter((other) => other !== one && compare(one.subtitle, other.subtitle) === 'same');
}

function preferred(equals: Candidate[]): Subtitle {
  return (equals.find(({ subtitle }) => subtitle.hearingImpaired) ?? equals[0]!).subtitle;
}

function compare(a: Subtitle, b: Subtitle): Relation {
  const apart = [...a.starts].flatMap(([words, start]) => (b.starts.has(words) ? [Math.abs(start - b.starts.get(words)!)] : []));
  if (apart.length < Math.max(8, Math.min(a.starts.size, b.starts.size) / 10)) return 'other words';
  apart.sort((x, y) => x - y);
  const isSame = apart[Math.floor(apart.length / 2)]! <= SAME_MS && apart[Math.floor(apart.length * 0.9)]! <= NEARLY_MS;
  return isSame ? 'same' : 'other times';
}

function hasSameTimes(a: Subtitle, b: Subtitle): boolean {
  return a.lines.length === b.lines.length && a.lines.every(({ start }, at) => start === b.lines[at]!.start);
}
