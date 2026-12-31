// The proposal of "Build my week": which show is on when. It only thinks; the page draws it and puts it on.
import { minutesOf, timeAt } from './dates.js';
import { spanOn } from './times.js';

const DAY = 24 * 60;
const SHORT = 60;
const LONG = 120;
/** Longer than this, and an hour holds only one episode. */
const LONG_EPISODE = 35;
/** What is left of a block between two others is worth it from here on. */
const LEAST = 30;

/**
 * Fills each date from `from` to `to` with the shows, `{ id, name, minutes, isStarred }`. The starred ones come first and
 * are Must-See there. Every show has its turn before one comes again, and none comes twice in a row. All days are the
 * same unless they are to be mixed.
 */
export function proposeWeek({ shows, dates, from, to, isMixed }) {
  const same = proposeDay(shows, from, to);
  return dates.flatMap((date) => (isMixed ? proposeDay(shows, from, to) : same).map((block) => ({ ...block, date })));
}

function proposeDay(shows, from, to) {
  const start = minutesOf(from);
  const end = minutesOf(to) > start ? minutesOf(to) : minutesOf(to) + DAY;
  const usual = ({ minutes }) => (minutes > LONG_EPISODE ? LONG : SHORT);
  // With few shows and much time each stays longer, so that the same one does not come back all day.
  const isRoomy = end - start >= 2 * shows.reduce((sum, show) => sum + usual(show), 0);
  const starred = shows.filter(({ isStarred }) => isStarred);
  let turns = [...starred, ...shuffled(shows.filter(({ isStarred }) => !isStarred))];
  let mornings = starred.length;
  const blocks = [];
  for (let at = start; at < end; ) {
    if (!turns.length) turns = shuffled(shows, blocks.at(-1)?.showId);
    const show = turns.shift();
    let long = Math.min(isRoomy ? LONG : usual(show), end - at);
    const left = end - at - long;
    // Nothing shorter than an hour is left at the end of the day.
    if (left > 0 && left < SHORT) long += left + long <= LONG ? left : left - SHORT;
    blocks.push({ showId: show.id, show: show.name, start: timeAt(at), end: timeAt(at + long), mustSee: mornings-- > 0 });
    at += long;
  }
  return blocks;
}

/** In any order, but not with `last` first. */
function shuffled(shows, last) {
  const all = [...shows];
  for (let at = all.length - 1; at > 0; at--) {
    const other = Math.floor(Math.random() * (at + 1));
    [all[at], all[other]] = [all[other], all[at]];
  }
  if (all.length > 1 && all[0].id === last) all.push(all.shift());
  return all;
}

/** The proposal with the next show in the place of one, on every day at that time unless the days are mixed. */
export function swapShow(blocks, { date, start, showId }, shows, isMixed) {
  const day = blocks.filter((block) => block.date === date);
  const at = day.findIndex((block) => block.start === start);
  const beside = [day[at - 1]?.showId, day[at + 1]?.showId];
  const from = shows.findIndex(({ id }) => id === showId);
  const next = [...shows.slice(from + 1), ...shows.slice(0, from)];
  const show = next.find(({ id }) => !beside.includes(id)) ?? next[0] ?? shows[from];
  return blocks.map((block) =>
    block.start === start && (!isMixed || block.date === date) ? { ...block, showId: show.id, show: show.name } : block,
  );
}

/** The parts of a proposal that are free of `blocks` and not over yet. */
export function intoFreeTime(proposed, blocks, { today, time }) {
  return proposed.flatMap((block) => {
    let parts = [spanOn(block, block.date)];
    for (const other of blocks) {
      const { from, to } = spanOn(other, block.date);
      parts = parts.flatMap((part) =>
        to <= part.from || from >= part.to ? [part] : [{ from: part.from, to: from }, { from: to, to: part.to }],
      );
    }
    return parts
      .filter(({ from, to }) => to - from >= LEAST && (block.date > today || (block.date === today && to > minutesOf(time))))
      .map(({ from, to }) => ({ ...block, start: timeAt(from), end: timeAt(to) }));
  });
}
