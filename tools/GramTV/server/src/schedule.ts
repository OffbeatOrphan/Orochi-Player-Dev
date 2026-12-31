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
}

/** An answer of Codename: Kaiju about an episode, and when it came. */
export interface Check {
  available: boolean;
  at: number;
}

const DAY = 24 * 60 * 60_000;
/** After so many episodes in a row with nothing to play, the rest of their season is passed over. */
const MOST_NOTHING = 2;
/** How long a block that is over can still be copied. */
const DAYS_KEPT = 365;

/** Whether an answer still counts. An empty one can also mean that the indexers were asked too fast. */
export function isFresh({ available, at }: Check, now: number): boolean {
  return now - at < (available ? 14 * DAY : DAY);
}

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
  for (const block of blocks) {
    const { id, showId, lock } = block;
    if (!offers.has(showId)) offers.set(showId, onOffer(state, showId, now));
    const planned: Planned[] =
      lock?.episodes ??
      take(following(state, showId, pointers[showId], offers.get(showId)!), episodesIn(state, block, now)).map((episode) => ({
        ...episode,
        used: false,
      }));
    const last = planned.at(-1);
    // One that is through already had its part in the pointer.
    if (last && !last.used) pointers[showId] = after(state, showId, last) ?? last;
    found.set(
      id,
      planned.map((episode) => ({
        ...episode,
        checked: lock !== undefined || known(state, showId, episode, now) === true,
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

/** How many episodes of the usual length, each with the break after it, begin in a block from now on, or after the one that plays. */
function episodesIn(state: State, block: Block, now: number): number {
  const show = state.shows[block.showId];
  const length = ((show && minutesOf(show)) ?? UNKNOWN_MINUTES) * 60_000 + state.settings.upNextMs;
  const playing = state.playback.plays.findLast(({ status, blockId }) => status === 'started' && blockId === block.id);
  const from = Math.max(startsAt(block), now, playing ? playing.at + length : 0);
  return Math.max(0, Math.ceil((endsAt(block) - from) / length));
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
      .map(({ lock: _, ...block }) => ({ ...block, id: randomUUID(), date: addDays(date, daysBetween(from, block.date)) }))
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
export function nextEpisode(state: State, turn: Turn, now: number): Episode | null {
  const planned = blockOf(state, turn)?.lock?.episodes.find(({ used }) => !used);
  if (planned) {
    const { season, episode, title } = planned;
    return { season, episode, title };
  }
  const { showId } = turn;
  const pointer = state.pointers[showId];
  const offer = onOffer(state, showId, now);
  return following(state, showId, pointer, offer).next().value ?? everything(state, showId, pointer).next().value ?? null;
}

/** An episode is used up, played or failed: its show goes on with the one after it. */
export function pass(state: State, turn: Turn, passed: EpisodeNumber, now: number): void {
  const { showId } = turn;
  const next = after(state, showId, passed);
  if (next) state.pointers[showId] = next;
  const own = blockOf(state, turn);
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

/** Whether there is something to play for an episode, as far as a check of the last days found out. */
function known(state: State, showId: string, episode: EpisodeNumber, now: number): boolean | undefined {
  const check = state.lockIn.checks[checkKey(showId, episode)];
  return check && isFresh(check, now) ? check.available : undefined;
}

/** Whether the search through a show ended without anything to play. */
export function hasNothing(state: State, showId: string, now: number): boolean {
  return onOffer(state, showId, now).size === 0;
}

/**
 * The episodes a show goes on with, as far as is known: those that have something to play, and those to be asked for next.
 *
 * A season whose first episode has nothing is passed over at once, and one that had something after 2 in a row with nothing:
 * the next season has its turn. Once each season
 * was, a second round goes on in each behind that place, and so on. From the second on, a round that found nothing ends the search. While a
 * show has nothing at all, only the episodes of its newest look are asked for.
 */
function onOffer(state: State, showId: string, now: number): Set<Episode> {
  /** Each with the round that comes to it: how often its season was passed over before it. */
  const there: { episode: Episode; round: number }[] = [];
  const open: { episode: Episode; round: number }[] = [];
  let [season, round, nothing, isGood] = [0, 0, 0, false];
  for (const episode of state.shows[showId]?.episodes ?? []) {
    if (episode.season !== season) [season, round, nothing, isGood] = [episode.season, 0, 0, false];
    const answer = known(state, showId, episode, now);
    nothing = answer === false ? nothing + 1 : 0;
    if (answer !== false) (answer ? there : open).push({ episode, round });
    isGood ||= answer === true;
    if (nothing === (isGood ? MOST_NOTHING : 1)) [round, nothing] = [round + 1, 0];
  }
  const current = Math.min(...open.map(({ round }) => round));
  // Without any luck yet, a second round goes on all the same.
  const goesOn = current <= 1 || there.some(({ round }) => round >= current - 1);
  const look = there.length ? undefined : state.lockIn.looks[showId];
  const asked = open.filter(({ episode, round }) =>
    look ? look.asks.includes(checkKey(showId, episode)) : goesOn && round === current,
  );
  return new Set([...there, ...asked].map(({ episode }) => episode));
}

/** The episodes of a show from one on, without end: after the last comes the first. */
function* everything(state: State, showId: string, from: EpisodeNumber | undefined): Generator<Episode, undefined> {
  const episodes = state.shows[showId]?.episodes ?? [];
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
  const episodes = state.shows[showId]?.episodes ?? [];
  const next = episodes.find((episode) => order(episode, passed) > 0) ?? episodes[0];
  return next ? { season: next.season, episode: next.episode } : null;
}

/** Below zero when `a` comes before `b`. */
export function order(a: EpisodeNumber, b: EpisodeNumber): number {
  return a.season - b.season || a.episode - b.episode;
}
