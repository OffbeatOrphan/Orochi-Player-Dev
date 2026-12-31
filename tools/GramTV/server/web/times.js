// Which time is free. Times are minutes since midnight, and a block that goes past midnight has more than a day has.
import { addDays, daysBetween, minutesOf, spanOf } from './dates.js';

const DAY = 24 * 60;
/** When the first show of a week begins, until somebody chose. */
const USUAL_START = 9 * 60;

const HALF_HOUR = 30;
/** For an episode nobody knows the length of. */
const UNKNOWN = 60;
/** So much a block may run over before it gets another half hour. */
const OVER = 5;

/** How long the usual block of a show is: so many episodes with the breaks after them, in whole half hours. */
export function usualLength({ minutes, breakMinutes = 0 }, inARow = 1) {
  const long = minutes ? minutes + breakMinutes : UNKNOWN;
  return Math.max(1, Math.ceil((long * inARow - OVER) / HALF_HOUR)) * HALF_HOUR;
}

/** The blocks that are on at a time on any of the dates, the earliest first. */
export function inTheWay(blocks, dates, start, minutes) {
  return blocks
    .filter((block) => dates.some((date) => meets(block, date, start, minutes)))
    .sort((a, b) => (a.date + a.start < b.date + b.start ? -1 : 1));
}

/** The first time from `from` on that is free on all of the dates, `null` when there is none on them. */
export function firstFree(blocks, dates, minutes, from) {
  for (let start = from; start < DAY; ) {
    const ends = dates.flatMap((date) =>
      blocks.filter((block) => meets(block, date, start, minutes)).map((block) => spanOn(block, date).to),
    );
    if (!ends.length) return start;
    start = Math.max(...ends);
  }
  return null;
}

/** Where a day of these begins: with its first show, else as the other days do. */
export function usualStart(blocks, dates) {
  const own = blocks.filter(({ date }) => dates.includes(date));
  const starts = (own.length ? own : blocks).map(({ start }) => minutesOf(start));
  return starts.length ? Math.min(...starts) : USUAL_START;
}

/** The time a block has on a date, in minutes since the midnight that date begins with. */
export function spanOn(block, date) {
  const { from, to } = spanOf(block);
  const away = daysBetween(date, block.date) * DAY;
  return { from: from + away, to: to + away };
}

function meets(block, date, start, minutes) {
  if (block.date < addDays(date, -1) || block.date > addDays(date, 1)) return false;
  const { from, to } = spanOn(block, date);
  return from < start + minutes && start < to;
}
