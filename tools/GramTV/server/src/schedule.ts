// Blocks, and which episode comes next for a show. Everything here reads or edits the state it is given.
import { randomUUID } from 'node:crypto';

import { addDays, daysBetween, momentOf, wall } from './clock.ts';
import type { State } from './store.ts';
import type { Episode } from './titles.ts';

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

type Times = Pick<Block, 'date' | 'start' | 'end'>;

/** Whether two blocks are in each other's way. Two that only touch are not. */
export function overlap(a: Times, b: Times): boolean {
  const from = (block: Times) => wall(block.date, block.start);
  const to = (block: Times) => wall(endDate(block), block.end);
  return from(a) < to(b) && from(b) < to(a);
}

/** The blocks that show anything on the dates from `from` to `to`, in order. */
export function blocksBetween(state: State, from: string, to: string): Block[] {
  const last = (block: Block) => (block.end === '00:00' ? block.date : endDate(block));
  return state.blocks
    .filter((block) => block.date <= to && last(block) >= from)
    .sort((a, b) => wall(a.date, a.start) - wall(b.date, b.start));
}

/** An episode in a block that is still ahead. */
export interface Ahead extends Episode {
  /** Codename: Kaiju has something to play for it. */
  checked: boolean;
  /** It had its turn already. */
  used: boolean;
}

/**
 * The episodes each block will show, for every block that is not over: each show goes on from block to block, from the
 * episode its pointer is at. A block that is on has only those that still fit.
 */
export function ahead(state: State, now: number): Map<string, Ahead[]> {
  const found = new Map<string, Ahead[]>();
  const pointers = { ...state.pointers };
  const blocks = state.blocks.filter((block) => endsAt(block) > now).sort((a, b) => startsAt(a) - startsAt(b));
  for (const block of blocks) {
    const { id, showId } = block;
    const episodes = take(following(state, showId, pointers[showId]), episodesIn(state, block, now));
    const next = episodes.length && after(state, showId, episodes.at(-1)!);
    if (next) pointers[showId] = next;
    found.set(id, episodes.map((episode) => ({ ...episode, checked: false, used: false })));
  }
  return found;
}

/** How many episodes of the usual length, each with the break after it, begin in a block, from now on. */
function episodesIn(state: State, block: Block, now: number): number {
  const length = (state.shows[block.showId]?.minutes ?? 30) * 60_000 + state.settings.upNextMs;
  const [start, end] = [startsAt(block), endsAt(block)];
  const begun = now > start ? Math.ceil((now - start) / length) : 0;
  return Math.max(0, Math.ceil((end - start) / length) - begun);
}

/** What a copy puts on the schedule, and what is in its way there. */
export interface Copy {
  blocks: Block[];
  instead: Block[];
}

/**
 * Copies `days` days from `from` on to each date in `to`. A copied day replaces what is on that day, and the evening
 * before or the morning after where they meet. What is over stays, and nothing is copied to a time that is over.
 * `clash` is a block that would meet another copy, or what is copied.
 */
export function copy(state: State, from: string, days: number, to: string[], now: number): Copy & { clash: Block | null } {
  const within = (block: Block, first: string) => block.date >= first && block.date < addDays(first, days);
  const source = state.blocks.filter((block) => within(block, from));
  const blocks = to.flatMap((date) =>
    source
      .map((block) => ({ ...block, id: randomUUID(), date: addDays(date, daysBetween(from, block.date)) }))
      .filter((block) => endsAt(block) > now),
  );
  const instead = state.blocks.filter(
    (block) =>
      !source.includes(block) &&
      ((endsAt(block) > now && to.some((date) => within(block, date))) || blocks.some((other) => overlap(block, other))),
  );
  const clash = source.concat(blocks).find((a) => blocks.some((b) => a !== b && overlap(a, b))) ?? null;
  return { blocks, instead, clash };
}

/** The episode a turn goes on with, `null` when its show has none. */
export function nextEpisode(state: State, { showId }: Turn): Episode | null {
  return following(state, showId, state.pointers[showId]).next().value ?? null;
}

/** An episode is used up, played or failed: its show goes on with the one after it. */
export function pass(state: State, { showId }: Turn, passed: EpisodeNumber): void {
  const next = after(state, showId, passed);
  if (next) state.pointers[showId] = next;
}

/** The episodes of a show from one on, without end: after the last comes the first. */
function* following(state: State, showId: string, from: EpisodeNumber | undefined): Generator<Episode, undefined> {
  const episodes = state.shows[showId]?.episodes ?? [];
  if (!episodes.length) return;
  const first = from ? episodes.findIndex((episode) => order(episode, from) >= 0) : 0;
  for (let at = Math.max(0, first); ; at = (at + 1) % episodes.length) yield episodes[at]!;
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
