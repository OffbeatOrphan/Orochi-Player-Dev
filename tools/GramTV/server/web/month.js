// The month: which weeks are filled and locked in.
import { addDays, addMonths, datesFrom, dayOfMonth, firstOfMonth, mondayOf, spanOf, weekday, weekName } from './dates.js';
import { make, onTheClock } from './page.js';

const MOST_SHOWS = 4;

/** The Mondays of the weeks that have a day in the month of a date. */
export function weeksOf(date) {
  const first = firstOfMonth(date);
  const next = addMonths(first, 1);
  const weeks = [];
  for (let monday = mondayOf(first); monday < next; monday = addDays(monday, 7)) weeks.push(monday);
  return weeks;
}

/** `act` has what a click does: `showWeek(monday)`, `showDay(date)`, `copyWeek(monday)` and `lockIn(from, to)`. */
export function monthTable({ date, blocks, today }, act) {
  const month = date.slice(0, 7);
  const on = (day) => blocks.filter((block) => block.date === day);

  return make(
    'table',
    { className: 'month' },
    make(
      'thead',
      {},
      make('tr', {}, make('th', { scope: 'col' }, 'Week'), ...datesFrom(mondayOf(date), 7).map((day) => make('th', { scope: 'col' }, weekday(day)))),
    ),
    make('tbody', {}, ...weeksOf(date).map(week)),
  );

  function week(monday) {
    const days = datesFrom(monday, 7);
    const own = days.flatMap(on);
    const isOver = days[6] < today;
    const button = (what, text, onclick) =>
      make('button', { type: 'button', className: 'second-button', id: `${what}-${monday}`, ariaLabel: `${text.replace('…', '')}: ${weekName(monday)}`, onclick }, text);
    const buttons = [];
    if (own.length) buttons.push(button('month-copy', 'Copy…', () => act.copyWeek(monday)));
    if (own.length && !isOver) buttons.push(button('month-lock', 'Lock In', () => act.lockIn(monday, days[6])));
    return make(
      'tr',
      { className: days.includes(today) ? 'this-week' : '' },
      make(
        'th',
        { scope: 'row' },
        make('button', { type: 'button', className: 'link', id: `week-${monday}`, onclick: () => act.showWeek(monday) }, weekName(monday)),
        ...weekWords(days.filter((day) => on(day).length).length, own).map(([text, kind]) => make('p', { className: kind }, text)),
        make('div', { className: 'buttons' }, ...buttons),
      ),
      ...days.map(cell),
    );
  }

  function cell(day) {
    const own = on(day);
    const hours = own.map(spanOf).reduce((sum, { from, to }) => sum + to - from, 0) / 60;
    const more = own.length - MOST_SHOWS;
    return make(
      'td',
      { className: [day === today && 'today', day < today && 'past', day.slice(0, 7) !== month && 'other-month'].filter(Boolean).join(' ') },
      make(
        'button',
        { type: 'button', className: 'link', id: `month-day-${day}`, ariaLabel: `${weekday(day)}, ${dayOfMonth(day)}`, onclick: () => act.showDay(day) },
        String(Number(day.slice(8))),
      ),
      make('span', { className: 'quiet' }, own.length ? ` ${Math.round(hours * 10) / 10} ${hours === 1 ? 'hour' : 'hours'}` : ''),
      make(
        'ul',
        {},
        ...own.slice(0, more === 1 ? own.length : MOST_SHOWS).map((block) =>
          make(
            'li',
            { className: block.lock },
            // The words are for a screen reader; the marks are explained by the week's own words beside them.
            block.lock === 'locked' ? make('span', { className: 'good', role: 'img', ariaLabel: 'Locked in:' }, '✓ ') : '',
            block.lock === 'nothing' ? make('span', { className: 'bad', role: 'img', ariaLabel: 'Nothing to play:' }, '✗ ') : '',
            `${onTheClock(block.start).replace(':00', '')} ${block.show}`,
          ),
        ),
      ),
      more > 1 ? make('p', { className: 'quiet' }, `and ${more} more`) : '',
    );
  }
}

/** `7 of 7 days filled`, and how far the week is locked in. */
export function weekWords(filled, blocks) {
  if (!blocks.length) return [['Empty', 'quiet']];
  const words = [[`${filled} of 7 days filled`, filled === 7 ? '' : 'quiet']];
  const count = (lock) => blocks.filter((block) => block.lock === lock).length;
  const locked = count('locked');
  if (locked === blocks.length) words.push(['✓ Locked in', 'good']);
  else if (locked) words.push([`${locked} of ${blocks.length} blocks locked in`, 'quiet']);
  else words.push(['Not locked in', 'quiet']);
  const nothing = count('nothing');
  if (nothing) words.push([nothing === 1 ? '1 block has nothing to play' : `${nothing} blocks have nothing to play`, 'bad']);
  return words;
}
