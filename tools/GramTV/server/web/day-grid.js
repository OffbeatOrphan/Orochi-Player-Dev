// Days side by side with their hours: the week, and one day on its own.
import { blockTitle, episodeMark, lockWords, timesOf } from './block-words.js';
import { addDays, minutesOf, spanOf, timeAt, weekday } from './dates.js';
import { icon, make, onTheClock } from './page.js';
import { poster } from './poster.js';

const HOUR = 60;
const SLOT = 30;
const DAY = 24 * HOUR;
/** The hours that always show. A block outside of them brings its own. */
const USUAL = { from: 8 * HOUR, to: DAY };

/** The posters of the last drawing: one that is still there is not loaded anew. */
let known = new Map();

/**
 * `act` has what a click does: `place(date, start)` for a free time, `open(block, event)`, `takeOff(block)`, `copyDay(date)` and `showDay(date)`;
 * and what the mouse begins when it goes down on a block, `move(event, block)`, on its lower edge, `stretch(event, block)`, or on a
 * free time, `paint(event)`.
 * `proposed` are blocks that are not on the schedule yet, and `swap(block)` is a click on one. `preview` is what the
 * picked show would add, `{ show, dates, start, minutes, isTaken }`, or where the mouse drags something, with `spans` of
 * `{ date, from, to }`. `lifted` is the block that is dragged, `selected` are the ids of those that a key takes off. `detailed` is for one day, with the name of every episode.
 */
export function dayGrid({ dates, blocks, proposed = [], preview = null, editing = null, lifted = null, selected = [], today, time }, act, detailed = false) {
  const ghosts = preview?.spans ?? preview?.dates.map((date) => ({ date, from: preview.start, to: preview.start + preview.minutes })) ?? [];
  const spans = [...[...blocks, ...proposed].filter(({ date }) => dates.includes(date)).map(spanOf), ...ghosts.filter(({ date }) => dates.includes(date))];
  const from = Math.floor(Math.min(USUAL.from, ...spans.map((span) => span.from)) / HOUR) * HOUR;
  const to = Math.ceil(Math.max(USUAL.to, ...spans.map((span) => span.to)) / HOUR) * HOUR;
  const posters = new Map();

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
  for (let hour = from; hour < to; hour += HOUR) hours.append(place(make('span', {}, onTheClock(timeAt(hour)).replace(':00', '')), hour));
  grid.append(make('div', { className: 'hours', ariaHidden: 'true' }, hours), ...dates.map(day));
  known = posters;
  return grid;

  function day(date) {
    const own = blocks.filter((block) => block.date === date);
    const before = blocks.find((block) => block.date === addDays(date, -1) && spanOf(block).to > DAY);
    const beforeEnds = before ? spanOf(before).to - DAY : 0;
    const busy = [{ from: 0, to: beforeEnds }, ...own.map(spanOf)];
    const name = `${weekday(date)}, ${Number(date.slice(8))}`;
    const isGone = (minutes) => date < today || (date === today && minutes <= minutesOf(time));
    const line = make('div', { className: 'line', onpointerdown: (event) => event.target.matches('.slot') && act.paint(event) });
    Object.assign(line.dataset, { date, from, hours: (to - from) / HOUR });

    for (let start = from; start < to; start += SLOT) {
      const slot = place(make('div', { className: 'slot' }), start, start + SLOT);
      if (start < DAY && !isGone(start + SLOT)) {
        // A click below a block that ends within the half hour begins at that block's end.
        const begin = busy.find((span) => span.from <= start && span.to > start && span.to < start + SLOT)?.to ?? start;
        slot.title = `Put a show here, at ${onTheClock(timeAt(begin))}`;
        slot.dataset.time = onTheClock(timeAt(begin));
        slot.onclick = () => act.place(date, begin);
      } else slot.classList.add('gone');
      line.append(slot);
    }
    if (beforeEnds > from) line.append(place(make('div', { className: 'before' }), from, beforeEnds));
    line.append(
      make('ul', {}, ...own.map(blockItem), ...proposed.filter((block) => block.date === date).map(proposedItem)),
      ...ghosts.filter((ghost) => ghost.date === date).map((ghost) => place(make('div', { className: preview.isTaken ? 'ghost taken' : 'ghost' }, preview.show.name), ghost.from, ghost.to)),
    );
    if (date === today && minutesOf(time) >= from) line.append(place(make('div', { className: 'now-line' }), minutesOf(time)));

    const copy = { type: 'button', id: `copy-${date}`, className: 'round-button', title: `Copy ${weekday(date)} to other days`, ariaLabel: `Copy ${weekday(date)} to other days`, onclick: () => act.copyDay(date) };
    const header = make(
      'header',
      {},
      make(
        'h3',
        {},
        make('button', { type: 'button', id: `day-${date}`, title: detailed ? '' : `Show only ${weekday(date)}`, onclick: () => act.showDay(date) }, `${weekday(date)} `, make('span', {}, String(Number(date.slice(8))))),
      ),
      own.length ? make('button', copy, icon('copy')) : '',
    );
    const section = make(
      'section',
      { ariaLabel: date === today ? `${name}, today` : name, className: date === today ? 'day today' : date < today ? 'day past' : 'day' },
      header,
      before ? make('p', { className: 'from-before' }, `Until ${onTheClock(before.end)}: ${before.show}`) : '',
      line,
    );
    section.dataset.date = date;
    return section;
  }

  function picture(key, show) {
    const own = known.get(key) ?? poster(show);
    posters.set(key, own);
    return own;
  }

  function blockItem(block) {
    const { id, show, showId, mustSee, lock, over, episodes } = block;
    const span = spanOf(block);
    const [words, kind] = lockWords(block);
    const title = blockTitle(block);
    const button = make(
      'button',
      { type: 'button', id: `block-${id}`, title, ariaLabel: title, onclick: (event) => act.open(block, event), onpointerdown: (event) => over || act.move(event, block) },
      picture(`${id} ${showId}`, { id: showId, name: show }),
      make(
        'span',
        { className: 'words' },
        make('b', {}, show),
        make('span', { className: 'when' }, mustSee ? icon('clock') : '', timesOf(block)),
        ...(lock === 'checking' || (detailed && lock === 'nothing') ? [make('span', { className: `state ${kind}` }, words)] : []),
        ...(detailed ? episodes.map((episode) => episodeMark(episode, true)) : []),
      ),
      lock === 'locked' ? make('span', { className: 'lock good' }, icon('check')) : lock === 'nothing' ? make('span', { className: 'lock bad' }, icon('cross')) : '',
    );
    const edge = over ? '' : make('span', { className: 'edge', title: 'Pull to make it longer or shorter', onpointerdown: (event) => act.stretch(event, block) });
    const off = make('button', { type: 'button', className: 'off', title: `Take ${show} off`, ariaLabel: `Take ${show} off, ${weekday(block.date)}, ${timesOf(block)}`, onclick: () => act.takeOff(block) }, icon('close'));
    return place(make('li', { className: `block ${lock} ${over ? 'over' : ''} ${id === editing || selected.includes(id) ? 'editing' : ''} ${id === lifted ? 'lifted' : ''}` }, button, off, edge), span.from, span.to);
  }

  function proposedItem(block) {
    const { show, showId, mustSee, date, start } = block;
    const span = spanOf(block);
    const title = `${show}, ${timesOf(block)}. ${mustSee ? 'Must-watch: it stays at its time.' : 'Click for another show.'}`;
    const button = make(
      'button',
      { type: 'button', id: `proposed-${date}-${start}`, title, ariaLabel: title, onclick: () => act.swap(block) },
      picture(`${date} ${start} ${showId}`, { id: showId, name: show }),
      make('span', { className: 'words' }, make('b', {}, show), make('span', { className: 'when' }, mustSee ? icon('clock') : '', timesOf(block))),
    );
    return place(make('li', { className: 'block proposed' }, button), span.from, span.to);
  }
}
