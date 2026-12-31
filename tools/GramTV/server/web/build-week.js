// The proposal of "Build my week": which show is on when. It only thinks; the page draws it and puts it on.
import { addDays, minutesOf, timeAt } from './dates.js';
import { spanOn } from './times.js';

const DAY = 24 * 60;
const SHORT = 60;
const LONG = 120;
/** Longer than this, and an hour holds only one episode. */
const LONG_EPISODE = 35;
/** For an episode nobody knows the length of. */
const UNKNOWN = 60;
/** What is left of a block between two others is worth it from here on. */
const LEAST = 30;
/** How much more often a favorite comes. */
const FAVORITE = 2;

/**
 * Fills each date of a week, which begins on a Monday, from `from` to `to`. A show is
 * `{ id, name, minutes, isFavorite, mustWatch }`. One with `mustWatch`, `{ start, days }` with Monday as day 0, is on
 * exactly then, and everything else is filled in around it: favorites in the peak hours and more often. None comes twice
 * in a row. All days have the same times and shows unless they are to be mixed. `notFirst` is a show that began the last
 * proposal, so that another one begins this one.
 */
export function proposeWeek({ shows, dates, from, to, peakFrom, peakTo, isMixed, notFirst }) {
  const start = minutesOf(from);
  const end = after(minutesOf(to), start);
  const peak = { from: minutesOf(peakFrom), to: after(minutesOf(peakTo), minutesOf(peakFrom)) };
  const fixed = shows
    .filter(({ mustWatch }) => mustWatch)
    .map((show) => {
      const at = minutesOf(show.mustWatch.start);
      // Past midnight it belongs to the evening before.
      const own = at + DAY < end ? at + DAY : at;
      return { show, from: own, to: own + usualLength(show), days: show.mustWatch.days };
    })
    .sort((a, b) => a.from - b.from);
  const regions = merged(fixed);
  const parts = partsOf(start, end, peak, regions);
  const same = fill(parts, shows, end - start, notFirst);

  return dates.flatMap((date, day) => {
    const own = [];
    for (const { show, from, to } of fixed.filter(({ days }) => days.includes(day))) {
      // Two that want the same time come one after the other.
      const begin = Math.max(from, own.at(-1)?.to ?? 0);
      own.push({ show, from: begin, to: begin + to - from, mustSee: true });
    }
    const rest = isMixed ? fill(parts, shows, end - start, notFirst) : same;
    return [...own, ...rest.flatMap((block) => without(block, own))]
      .sort((a, b) => a.from - b.from)
      .map(({ show, from, to, mustSee = false }) => ({ showId: show.id, show: show.name, day: date, ...timesOn(date, from, to), mustSee }));
  });
}

const after = (minutes, start) => (minutes > start ? minutes : minutes + DAY);

const usualLength = ({ minutes }) => ((minutes ?? UNKNOWN) > LONG_EPISODE ? LONG : SHORT);

const timesOn = (date, from, to) => ({ date: addDays(date, Math.floor(from / DAY)), start: timeAt(from), end: timeAt(to) });

/** The times that hold a must-watch show on any day, with the shows of each. */
function merged(fixed) {
  const regions = [];
  for (const { show, from, to } of fixed) {
    const last = regions.at(-1);
    if (last && from < last.to) {
      last.to = Math.max(last.to, to);
      last.shows.push(show.id);
    } else regions.push({ from, to, shows: [show.id] });
  }
  return regions;
}

/** The time from `start` to `end`, cut where the peak hours and the must-watch shows begin and end. */
function partsOf(start, end, peak, regions) {
  const cuts = [start, end, peak.from, peak.to, ...regions.flatMap(({ from, to }) => [from, to])];
  const times = [...new Set(cuts)].filter((at) => at >= start && at <= end).sort((a, b) => a - b);
  const near = (from, to) => regions.filter((region) => region.from <= to && region.to >= from).flatMap(({ shows }) => shows);
  return times.slice(1).map((to, at) => ({
    from: times[at],
    to,
    isPeak: times[at] >= peak.from && times[at] < peak.to,
    /** The must-watch shows at its beginning and at its end. */
    before: near(times[at], times[at]),
    behind: near(to, to),
  }));
}

/** Fills the parts one after the other with the show that had the least of its share so far. */
function fill(parts, shows, long, notFirst) {
  // Long steady blocks, unless some of the shows would find no room then.
  const isRoomy = long >= shows.length * LONG;
  const count = new Map(shows.map(({ id }) => [id, 0]));
  const share = ({ id, isFavorite }) => (count.get(id) + 1) / (isFavorite ? FAVORITE : 1);
  const blocks = [];

  function next(isPeak, avoid) {
    const last = blocks.at(-1)?.show.id;
    const others = shows.filter(({ id }) => id !== last);
    const free = others.filter(({ id }) => !avoid.includes(id));
    const favorites = isPeak ? free.filter(({ isFavorite }) => isFavorite) : [];
    const all = [favorites, free, others, shows].find((some) => some.length);
    const least = Math.min(...all.map(share));
    const lowest = all.filter((show) => share(show) === least);
    const equal = lowest.some(({ isFavorite }) => isFavorite) ? lowest.filter(({ isFavorite }) => isFavorite) : lowest;
    return equal[Math.floor(Math.random() * equal.length)];
  }

  for (const { from, to, isPeak, before, behind } of parts) {
    if (to - from < LEAST) continue;
    for (let at = from; at < to; ) {
      const isLast = to - at <= LONG;
      const avoid = [...(at === from ? before : []), ...(isLast ? behind : []), ...(blocks.length ? [] : [notFirst])];
      const show = next(isPeak, avoid);
      let own = Math.min(isRoomy ? LONG : usualLength(show), to - at);
      const left = to - at - own;
      // Nothing shorter than an hour is left at the end.
      if (left > 0 && left < SHORT) own += left + own <= LONG ? left : left - SHORT;
      blocks.push({ show, from: at, to: at + own });
      count.set(show.id, count.get(show.id) + 1);
      at += own;
    }
  }
  return blocks;
}

/** What is left of a block beside others, in parts that are worth it. */
function without(block, others) {
  let parts = [block];
  for (const { from, to } of others) {
    parts = parts.flatMap((part) =>
      to <= part.from || from >= part.to ? [part] : [{ ...part, to: from }, { ...part, from: to }],
    );
  }
  return parts.filter(({ from, to }) => to - from >= LEAST);
}

/**
 * The proposal with the next show in the place of one, on every day at that time unless the days are mixed. A must-watch
 * show stays.
 */
export function swapShow(blocks, { day, start, showId }, shows, isMixed) {
  const own = blocks.filter((block) => block.day === day);
  const at = own.findIndex((block) => block.start === start);
  const beside = [own[at - 1]?.showId, own[at + 1]?.showId];
  const from = shows.findIndex(({ id }) => id === showId);
  const next = [...shows.slice(from + 1), ...shows.slice(0, from)];
  const show = next.find(({ id }) => !beside.includes(id)) ?? next[0] ?? shows[from];
  return blocks.map((block) =>
    block.start === start && !block.mustSee && (!isMixed || block.day === day) ? { ...block, showId: show.id, show: show.name } : block,
  );
}

/** The parts of a proposal that are free of `blocks` and not over yet. */
export function intoFreeTime(proposed, blocks, { today, time }) {
  return proposed.flatMap((block) => {
    const { date } = block;
    return without(spanOn(block, date), blocks.map((other) => spanOn(other, date)))
      .filter(({ to }) => date > today || (date === today && to > minutesOf(time)))
      .map(({ from, to }) => ({ ...block, ...timesOn(date, from, to) }));
  });
}
