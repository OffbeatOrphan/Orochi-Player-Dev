// Days side by side with their hours: the week, and one day on its own.
import { blockTitle, episodeMark, hueOf, lockWords, timesOf } from './block-words.js';
import { addDays, dayOfMonth, minutesOf, spanOf, timeAt, weekday } from './dates.js';
import { make, onTheClock } from './page.js';

const HOUR = 60;
const SLOT = 30;
/** The hours that always show. A block outside of them brings its own. */
const USUAL = { from: 6 * HOUR, to: 24 * HOUR };

/**
 * `act` has what a click does: `add(date, start, end)`, `open(block)`, `copyDay(date)` and `showDay(date)`.
 * `detailed` is for one day, with the name of every episode.
 */
export function dayGrid({ dates, blocks, today, time }, act, detailed = false) {
  const spans = blocks.filter(({ date }) => dates.includes(date)).map(spanOf);
  const from = Math.floor(Math.min(USUAL.from, ...spans.map((span) => span.from)) / HOUR) * HOUR;
  const to = Math.ceil(Math.max(USUAL.to, ...spans.map((span) => span.to)) / HOUR) * HOUR;

  const grid = make('div', { className: detailed ? 'day-grid detailed' : 'day-grid' });
  grid.style.setProperty('--days', dates.length);
  grid.style.setProperty('--hours', (to - from) / HOUR);

  /** Puts an element where its minutes are. */
  const place = (element, start, end = start) => {
    element.style.setProperty('--at', (start - from) / HOUR);
    element.style.setProperty('--long', (end - start) / HOUR);
    return element;
  };

  const hours = make('div', { className: 'hours-line' });
  for (let hour = from; hour < to; hour += HOUR) {
    const text = onTheClock(timeAt(hour)).replace(':00', '');
    hours.append(place(make('span', { className: hour >= USUAL.to ? 'next-day' : '' }, text), hour));
  }
  if (dates.includes(today) && minutesOf(time) >= from) {
    hours.append(place(make('span', { className: 'now' }, onTheClock(time)), minutesOf(time)));
  }
  grid.append(make('div', { className: 'hours', ariaHidden: 'true' }, hours), ...dates.map(day));
  return grid;

  function day(date) {
    const own = blocks.filter((block) => block.date === date);
    const before = blocks.find((block) => block.date === addDays(date, -1) && spanOf(block).to > USUAL.to);
    const beforeEnds = before ? spanOf(before).to - USUAL.to : 0;
    const name = `${weekday(date)}, ${dayOfMonth(date)}`;
    const line = make('div', { className: 'line' });

    for (let start = from; start < to; start += SLOT) {
      const slot = place(make('div', { className: start >= USUAL.to ? 'slot next-day' : 'slot' }), start, start + SLOT);
      if (start < USUAL.to) {
        slot.title = `Add a show at ${onTheClock(timeAt(start))}`;
        slot.onclick = () => add(start);
      }
      line.append(slot);
    }
    if (beforeEnds > from) line.append(place(make('div', { className: 'before' }), from, beforeEnds));
    line.append(make('ul', {}, ...own.map(blockItem)));

    const showDay = { type: 'button', id: `day-${date}`, title: `Show only ${name}`, onclick: () => act.showDay(date) };
    const addShow = { type: 'button', id: `add-${date}`, ariaLabel: `Add a show on ${name}`, title: 'Add a show', onclick: () => add(null) };
    const copyDay = { type: 'button', id: `copy-${date}`, ariaLabel: `Copy ${name} to other days`, onclick: () => act.copyDay(date) };
    // One day on its own has its name and its Copy above the grid.
    const header = detailed
      ? make('header', {}, make('button', addShow, 'Add a show'))
      : make(
          'header',
          {},
          make('h3', {}, make('button', showDay, weekday(date), ' ', make('span', { className: 'date' }, dayOfMonth(date)))),
          make('button', addShow, '+'),
          make('button', copyDay, 'Copy'),
        );
    const section = make(
      'section',
      { ariaLabel: date === today ? `${name}, today` : name, className: date === today ? 'day today' : date < today ? 'day past' : 'day' },
      header,
      make('p', { className: 'from-before' }, before ? `Until ${onTheClock(before.end)}: ${before.show}` : ''),
      line,
    );
    section.dataset.date = date;
    return section;

    /** The form for a free time: from there on for an hour, or as long as there is room. */
    function add(clicked) {
      const busy = own.map(spanOf);
      const ends = Math.max(beforeEnds, ...busy.map((span) => span.to));
      let start = clicked ?? (ends || 9 * HOUR);
      // A click below a block that ends within the half hour begins at that block's end.
      for (const span of [{ from: 0, to: beforeEnds }, ...busy]) {
        if (span.from <= start && span.to > start && span.to < start + SLOT) start = span.to;
      }
      start = Math.min(start, USUAL.to - SLOT);
      const next = Math.min(...busy.map((span) => span.from).filter((at) => at > start));
      act.add(date, timeAt(start), timeAt(Math.min(start + HOUR, next)));
    }
  }

  function blockItem(block) {
    const { id, show, showId, mustSee, lock, over, episodes } = block;
    const span = spanOf(block);
    const [words, kind] = lockWords(block);
    const title = blockTitle(block);
    // A short block has room for one line only: whether all is well comes first in it.
    const button = make(
      'button',
      { type: 'button', id: `block-${id}`, title, ariaLabel: title, onclick: () => act.open(block) },
      make(
        'span',
        {},
        make('span', { className: kind }, lock === 'locked' ? '✓ ' : lock === 'nothing' ? '✗ ' : ''),
        make('b', {}, mustSee ? `★ ${show}` : show),
        ' ',
        ...(lock === 'nothing' || lock === 'checking' || detailed ? [make('span', { className: kind }, words.replace('✓ ', '')), ' '] : []),
        timesOf(block),
      ),
      make('span', {}, ...episodes.map((episode) => episodeMark(episode, detailed))),
    );
    const item = place(make('li', { className: `block ${lock} ${over ? 'over' : ''}` }, button), span.from, span.to);
    item.style.setProperty('--hue', hueOf(showId));
    return item;
  }
}
