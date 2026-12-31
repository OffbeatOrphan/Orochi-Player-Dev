// Blocks, and which episode comes next for a show. Everything here reads or edits the state it is given.
import { randomUUID } from 'node:crypto';

import { addDays, dateOf, daysBetween, momentOf, wall } from './clock.ts';
import type { State } from './store.ts';
import type { Episode, Show } from './titles.ts';

export interface EpisodeNumber {
  season: number;
  episode: number;
}

/** A show on one date from a start to an end time. An end at or before the start is on the next day. */
export interface Block {
  id: string;
  showId: string;
  date: string;
  start: string;
  end: string;
  mustSee: boolean;
  /** The episode somebody chose for this very block. It is on first, and its show stays where it is. */
  pick?: EpisodeNumber & { used: boolean };
  /** Only once Lock In is through with it. */
  lock?: Lock;
}

/** What Lock In settled for a block. */
export interface Lock {
  /** Each was checked: there is something to play for it. */
  episodes: Planned[];
  /** The show has nothing at all to play. */
  nothing: boolean;
}

export interface Planned extends Episode {
  /** It had its turn already. */
  used: boolean;
  /** It was chosen for this block, so it does not move its show on. */
  picked?: true;
}

/** An answer of Codename: Kaiju about an episode, and when it came. It is remembered for good, so that nothing is searched twice. */
export interface Check {
  available: boolean;
  at: number;
}

/** After so many episodes in a row with nothing to play, the rest of their season is passed over. */
const MOST_NOTHING = 2;
/** How long a block that is over can still be copied. */
const DAYS_KEPT = 56;

/** What fills the screen for now: a show, in its block or outside of any. */
export interface Turn {
  showId: string;
  blockId: string | null;
}

export function endDate(block: Times): string {
  return block.end <= block.start ? addDays(block.date, 1) : block.date;
}

export function startsAt(block: Block): number {
  return momentOf(block.date, block.start);
}

export function endsAt(block: Block): number {
  return momentOf(endDate(block), block.end);
}

export function blockAt(state: State, moment: number): Block | null {
  return state.blocks.find((block) => startsAt(block) <= moment && moment < endsAt(block)) ?? null;
}

/** Drops the blocks that are over for so long that nobody copies them any more. */
export function dropOld(state: State, now: number): void {
  const first = addDays(dateOf(now), -DAYS_KEPT);
  const kept = state.blocks.filter((block) => block.date >= first);
  if (kept.length === state.blocks.length) return;
  const ids = new Set(kept.map(({ id }) => id));
  state.blocks = kept;
  state.lockIn.asked = state.lockIn.asked.filter((id) => ids.has(id));
}

/** Until when a show has the TV when an episode of it begins at a moment: its usual length and the break after it. */
function lengthOf(state: State, showId: string): number {
  const show = state.shows[showId];
  return ((show && minutesOf(show)) ?? UNKNOWN_MINUTES) * 60_000 + state.settings.upNextMs;
}

/**
 * The block an episode that begins at a moment belongs to. A block's first episode always plays, however late it is.
 * Another one begins only when at least half of it still fits: otherwise the block after it begins at once. Without one
 * that follows directly, a block goes on until its end.
 */
export function blockFor(state: State, moment: number): Block | null {
  const block = blockAt(state, moment);
  if (!block || !state.playback.shown.includes(block.id)) return block;
  const end = endsAt(block);
  if (end - moment >= lengthOf(state, block.showId) / 2) return block;
  return state.blocks.find((other) => startsAt(other) === end) ?? block;
}

type Times = Pick<Block, 'date' | 'start' | 'end'>;

/** Whether two blocks are in each other's way. Two that only touch are not. */
export function overlap(a: Times, b: Times): boolean {
  const [aFrom, aTo] = spanOf(a);
  const [bFrom, bTo] = spanOf(b);
  return aFrom < bTo && bFrom < aTo;
}

function spanOf(block: Times): [number, number] {
  return [wall(block.date, block.start), wall(endDate(block), block.end)];
}

/** The blocks that show anything on the dates from `from` to `to`, in order. */
export function blocksBetween(state: State, from: string, to: string): Block[] {
  const last = (block: Block) => (block.end === '00:00' ? block.date : endDate(block));
  return state.blocks
    .filter((block) => block.date <= to && last(block) >= from)
    .sort((a, b) => wall(a.date, a.start) - wall(b.date, b.start));
}

/** An episode of a block. */
export interface Ahead extends Planned {
  /** There is something to play for it. */
  checked: boolean;
}

/**
 * The episodes each block will show, for every block that is not over, the soonest first: each show goes on from block
 * to block, from the episode its pointer is at. A block that is on has only those that still fit, and a locked one those
 * it was locked with.
 */
export function ahead(state: State, now: number): Map<string, Ahead[]> {
  const found = new Map<string, Ahead[]>();
  const offers = new Map<string, Set<Episode>>();
  const pointers = { ...state.pointers };
  const blocks = state.blocks.filter((block) => endsAt(block) > now).sort((a, b) => startsAt(a) - startsAt(b));
  for (const [at, block] of blocks.entries()) {
    const { id, showId, lock } = block;
    const next = blocks[at + 1];
    const isFollowed = next !== undefined && startsAt(next) === endsAt(block);
    if (!offers.has(showId)) offers.set(showId, onOffer(state, showId));
    const planned: Planned[] =
      lock?.episodes ??
      plan(state, block, pointers[showId], offers.get(showId)!, episodesIn(state, block, now, isFollowed));
    const last = planned.findLast(({ picked }) => !picked);
    // One that is through already had its part in the pointer.
    if (last && !last.used) pointers[showId] = after(state, showId, last) ?? last;
    found.set(
      id,
      planned.map((episode) => ({
        ...episode,
        checked: lock !== undefined || known(state, showId, episode) === true,
      })),
    );
  }
  return found;
}

/** How long an episode of a show is, `null` when neither the site with the shows nor the TV said it. */
export function minutesOf({ minutes, played }: Show): number | null {
  return minutes ?? played;
}

/** What is planned for an episode nobody knows the length of. */
const UNKNOWN_MINUTES = 60;

/** So many episodes for a block that is not locked: the one that was chosen for it, and then those its show goes on with. */
function plan(state: State, block: Block, from: EpisodeNumber | undefined, offer: Set<Episode>, count: number): Planned[] {
  const picked = count > 0 ? pickOf(state, block) : null;
  const rest = take(following(state, block.showId, from, offer), picked ? count - 1 : count);
  return [
    ...(picked ? [{ ...picked, used: false, picked: true as const }] : []),
    ...rest.map((episode) => ({ ...episode, used: false })),
  ];
}

/** The episode that was chosen for a block, while it is still to come and nothing speaks against it. */
function pickOf(state: State, { showId, pick, lock }: Block): Episode | null {
  if (lock) return lock.episodes.find(({ picked, used }) => picked && !used) ?? null;
  if (!pick || pick.used || known(state, showId, pick) === false) return null;
  return state.shows[showId]?.episodes.find((episode) => order(episode, pick) === 0) ?? null;
}

/** The episodes of a show that come into question at all: without the seasons that are skipped. */
export function episodesOf(state: State, showId: string): Episode[] {
  const { episodes = [], skipped = [] } = state.shows[showId] ?? {};
  if (!skipped.length) return episodes;
  const used = episodes.filter(({ season }) => !skipped.includes(season));
  // The site can have taken away the last season that was left.
  return used.length ? used : episodes;
}

/**
 * How many episodes of the usual length, each with the break after it, begin in a block from now on. The one that plays
 * in it now goes to its end first. It goes by the rule of `blockFor`.
 */
function episodesIn(state: State, block: Block, now: number, isFollowed: boolean): number {
  const length = lengthOf(state, block.showId);
  const playing = state.playback.plays.findLast(({ status, blockId }) => status === 'started' && blockId === block.id);
  const from = Math.max(startsAt(block), now, playing ? playing.at + length : 0);
  const left = endsAt(block) - from;
  if (left <= 0) return 0;
  if (!isFollowed) return Math.ceil(left / length);
  const first = state.playback.shown.includes(block.id) ? 0 : 1;
  return first + Math.max(0, Math.round(left / length - first));
}

export interface Copy {
  blocks: Block[];
  /** What is in its way there. */
  instead: Block[];
  /** One that would meet another copy, or what is copied. */
  clash: Block | null;
}

/**
 * Copies `days` days from `from` on to each date in `to`. A copied day replaces what is on that day, and the evening
 * before or the morning after where they meet. What is over stays, and nothing is copied to a time that is over, or that
 * the clock skips.
 */
export function copy(state: State, from: string, days: number, to: string[], now: number): Copy {
  const windows = to.map((first) => [first, addDays(first, days)] as const);
  const sourceEnd = addDays(from, days);
  const source = state.blocks.filter((block) => block.date >= from && block.date < sourceEnd);
  const sourceSet = new Set(source);
  const blocks = to.flatMap((date) =>
    source
      .map(({ lock: _, pick: __, ...block }) => ({ ...block, id: randomUUID(), date: addDays(date, daysBetween(from, block.date)) }))
      .filter((block) => endsAt(block) > now && endsAt(block) > startsAt(block)),
  );
  const copySpans = blocks.map((block) => ({ block, span: spanOf(block) })).sort((a, b) => a.span[0] - b.span[0]);
  const copyStarts = copySpans.map(({ span }) => span[0]);
  const overlapsAnyCopy = (block: Block): boolean => {
    if (!copySpans.length) return false;
    const [bFrom, bTo] = spanOf(block);
    // Find first copy with start >= bTo; check backwards from there while copy could reach bFrom.
    let lo = 0;
    let hi = copyStarts.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (copyStarts[mid]! < bTo) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo - 1; i >= 0; i--) {
      if (copySpans[i]!.span[1] > bFrom) return true;
      // Spans are at most 24 hours long; once start is > 24h before bFrom, no earlier span can overlap.
      if (bFrom - copyStarts[i]! > 24 * 60 * 60_000) break;
    }
    return false;
  };
  const instead = state.blocks.filter(
    (block) =>
      !sourceSet.has(block) &&
      ((endsAt(block) > now && windows.some(([first, end]) => block.date >= first && block.date < end)) || overlapsAnyCopy(block)),
  );
  const combined = [
    ...source.map((block) => ({ block, isCopy: false, span: spanOf(block) })),
    ...copySpans.map(({ block, span }) => ({ block, isCopy: true, span })),
  ].sort((a, b) => a.span[0] - b.span[0]);
  let clash: Block | null = null;
  for (let i = 0; i + 1 < combined.length; i++) {
    const a = combined[i]!;
    const b = combined[i + 1]!;
    if (a.span[1] > b.span[0] && (a.isCopy || b.isCopy)) {
      clash = a.block;
      break;
    }
  }
  return { blocks, instead, clash };
}

/**
 * The episode a turn goes on with, `null` when its show has none: in a locked block the next one of those, else the one
 * the show's pointer is at, or the next one after it that is on offer. When none is, it is the pointer's all the same.
 */
export function nextEpisode(state: State, turn: Turn): Episode | null {
  const own = blockOf(state, turn);
  const planned = (own && pickOf(state, own)) ?? own?.lock?.episodes.find(({ used }) => !used);
  if (planned) {
    const { season, episode, title } = planned;
    return { season, episode, title };
  }
  const { showId } = turn;
  const pointer = state.pointers[showId];
  const offer = onOffer(state, showId);
  return following(state, showId, pointer, offer).next().value ?? everything(state, showId, pointer).next().value ?? null;
}

/** An episode is used up, played or failed: its show goes on with the one after it. */
export function pass(state: State, turn: Turn, passed: EpisodeNumber, now: number): void {
  const { showId } = turn;
  const own = blockOf(state, turn);
  const picked = own ? pickOf(state, own) : null;
  if (own?.pick && picked && order(picked, passed) === 0) {
    own.pick.used = true;
    for (const planned of own.lock?.episodes ?? []) if (planned.picked) planned.used = true;
    return;
  }
  const next = after(state, showId, passed);
  if (next) state.pointers[showId] = next;
  // A show of the safety net uses up nothing that is locked, also when it is a show of the schedule.
  if (!own) return;
  const isOpen = (block: Block) => block.showId === showId && block.lock?.episodes.some(({ used }) => !used);
  // Once its own block is through, the one that would have begun with this episode does not show it again.
  const block = isOpen(own)
    ? own
    : state.blocks.filter((block) => isOpen(block) && endsAt(block) > now).sort((a, b) => startsAt(a) - startsAt(b))[0];
  const planned = block?.lock?.episodes.find(({ used }) => !used);
  if (planned && order(planned, passed) === 0) planned.used = true;
}

/** The block of a turn, unless another show stands in for the block's own. */
function blockOf(state: State, { showId, blockId }: Turn): Block | undefined {
  return state.blocks.find((block) => block.id === blockId && block.showId === showId);
}

export function checkKey(showId: string, { season, episode }: EpisodeNumber): string {
  return `${showId}:${season}:${episode}`;
}

/** Whether there is something to play for an episode, as far as a check found out. */
function known(state: State, showId: string, episode: EpisodeNumber): boolean | undefined {
  return state.lockIn.checks[checkKey(showId, episode)]?.available;
}

/** Whether the search through a show ended without anything to play. */
export function hasNothing(state: State, showId: string): boolean {
  return onOffer(state, showId).size === 0;
}

/**
 * The episodes a show goes on with, as far as is known: those that have something to play, and those to be asked for next.
 *
 * A season whose first episode has nothing is passed over at once, and one that had something, or is the only one, after 2 in a
 * row with nothing:
 * the next season has its turn. Once each season
 * was, a second round goes on in each behind that place, and so on. A round that found nothing ends the search. While a
 * show has nothing at all, only the episodes of its newest look are asked for.
 */
function onOffer(state: State, showId: string): Set<Episode> {
  /** Each with the round that comes to it: how often its season was passed over before it. */
  const there: { episode: Episode; round: number }[] = [];
  const open: { episode: Episode; round: number }[] = [];
  let [season, round, nothing, isGood] = [0, 0, 0, false];
  const episodes = episodesOf(state, showId);
  const isOnlySeason = episodes.at(0)?.season === episodes.at(-1)?.season;
  for (const episode of episodes) {
    if (episode.season !== season) [season, round, nothing, isGood] = [episode.season, 0, 0, false];
    const answer = known(state, showId, episode);
    nothing = answer === false ? nothing + 1 : 0;
    if (answer !== false) (answer ? there : open).push({ episode, round });
    isGood ||= answer === true;
    if (nothing === (isGood || isOnlySeason ? MOST_NOTHING : 1)) [round, nothing] = [round + 1, 0];
  }
  const current = Math.min(...open.map(({ round }) => round));
  const goesOn = current === 0 || there.some(({ round }) => round >= current - 1);
  const look = there.length ? undefined : state.lockIn.looks[showId];
  const asked = open.filter(({ episode, round }) =>
    look ? look.asks.includes(checkKey(showId, episode)) : goesOn && round === current,
  );
  return new Set([...there, ...asked].map(({ episode }) => episode));
}

/** The episodes of a show from one on, without end: after the last comes the first. */
function* everything(state: State, showId: string, from: EpisodeNumber | undefined): Generator<Episode, undefined> {
  const episodes = episodesOf(state, showId);
  if (!episodes.length) return;
  const first = from ? episodes.findIndex((episode) => order(episode, from) >= 0) : 0;
  for (let at = Math.max(0, first); ; at = (at + 1) % episodes.length) yield episodes[at]!;
}

/** The same, but only those that are on offer. */
function* following(
  state: State,
  showId: string,
  from: EpisodeNumber | undefined,
  offer: Set<Episode>,
): Generator<Episode, undefined> {
  if (!offer.size) return;
  for (const episode of everything(state, showId, from)) if (offer.has(episode)) yield episode;
}

function take(episodes: Iterable<Episode>, count: number): Episode[] {
  const taken: Episode[] = [];
  for (const episode of episodes) {
    if (taken.length >= count) break;
    taken.push(episode);
  }
  return taken;
}

function after(state: State, showId: string, passed: EpisodeNumber): EpisodeNumber | null {
  const episodes = episodesOf(state, showId);
  const next = episodes.find((episode) => order(episode, passed) > 0) ?? episodes[0];
  return next ? { season: next.season, episode: next.episode } : null;
}

/** Below zero when `a` comes before `b`. */
export function order(a: EpisodeNumber, b: EpisodeNumber): number {
  return a.season - b.season || a.episode - b.episode;
}
