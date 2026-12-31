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
    const episodes = following(state, showId, pointers[showId]).take(episodesIn(state, block, now)).toArray();
    const next = episodes.length && after(state, showId, episodes.at(-1)!);
    if (next) pointers[showId] = next;
    found.set(id, episodes.map((episode) => ({ ...episode, checked: false, used: false })));
  }
  return found;
}

/** How many episodes of the usual length begin in a block, from now on. */
function episodesIn(state: State, block: Block, now: number): number {
  const length = (state.shows[block.showId]?.minutes ?? 30) * 60_000;
  const [start, end] = [startsAt(block), endsAt(block)];
  const begun = now > start ? Math.ceil((now - start) / length) : 0;
  return Math.max(0, Math.ceil((end - start) / length) - begun);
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

function after(state: State, showId: string, passed: EpisodeNumber): EpisodeNumber | null {
  const episodes = state.shows[showId]?.episodes ?? [];
  const next = episodes.find((episode) => order(episode, passed) > 0) ?? episodes[0];
  return next ? { season: next.season, episode: next.episode } : null;
}

/** Below zero when `a` comes before `b`. */
export function order(a: EpisodeNumber, b: EpisodeNumber): number {
  return a.season - b.season || a.episode - b.episode;
}
