// Blocks, and which episode comes next for a show. Everything here reads or edits the state it is given.
import { addDays, momentOf, wall } from './clock.ts';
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

export function endDate(block: Pick<Block, 'date' | 'start' | 'end'>): string {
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

/** The block that is in the way of a new one. Two blocks that only touch are not. */
export function overlapping(state: State, wanted: Pick<Block, 'date' | 'start' | 'end'>): Block | null {
  const from = (block: typeof wanted) => wall(block.date, block.start);
  const to = (block: typeof wanted) => wall(endDate(block), block.end);
  return state.blocks.find((block) => from(block) < to(wanted) && from(wanted) < to(block)) ?? null;
}

/** The blocks that show anything on the dates from `from` to `to`, in order. */
export function blocksBetween(state: State, from: string, to: string): Block[] {
  const last = (block: Block) => (block.end === '00:00' ? block.date : endDate(block));
  return state.blocks
    .filter((block) => block.date <= to && last(block) >= from)
    .sort((a, b) => wall(a.date, a.start) - wall(b.date, b.start));
}

/** The episode a turn goes on with, `null` when its show has none. */
export function nextEpisode(state: State, { showId }: Turn): Episode | null {
  const episodes = state.shows[showId]?.episodes ?? [];
  const pointer = state.pointers[showId];
  return (pointer && episodes.find((episode) => order(episode, pointer) >= 0)) ?? episodes[0] ?? null;
}

/** An episode is used up, played or failed: its show goes on with the one after it, and after the last with the first. */
export function pass(state: State, { showId }: Turn, passed: EpisodeNumber): void {
  const episodes = state.shows[showId]?.episodes ?? [];
  const next = episodes.find((episode) => order(episode, passed) > 0) ?? episodes[0];
  if (next) state.pointers[showId] = { season: next.season, episode: next.episode };
}

/** Below zero when `a` comes before `b`. */
export function order(a: EpisodeNumber, b: EpisodeNumber): number {
  return a.season - b.season || a.episode - b.episode;
}
