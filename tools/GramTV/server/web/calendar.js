// The calendar: the week, a day or a month, and what is done with them.
import { openBlockForm } from './block-form.js';
import { openCopyDay, openCopyWeek } from './copy-form.js';
import { addDays, addMonths, datesFrom, daysBetween, firstOfMonth, mondayOf, monthName, weekName } from './dates.js';
import { dayGrid } from './day-grid.js';
import { lockInBar } from './lockin.js';
import { monthTable, weeksOf } from './month.js';
import { dayName, get, make, messageLine, post, run } from './page.js';

/** By the name in the address, as `#week/2026-03-02`. `dates` are the first and the last that a view shows. */
const VIEWS = {
  week: {
    name: 'Week',
    title: (date) => `Week of ${weekName(mondayOf(date))}`,
    dates: (date) => [mondayOf(date), addDays(mondayOf(date), 6)],
    move: (date, by) => addDays(date, by * 7),
  },
  day: { name: 'Day', title: dayName, dates: (date) => [date, date], move: addDays },
  month: {
    name: 'Month',
    title: monthName,
    dates: (date) => [weeksOf(date)[0], addDays(weeksOf(date).at(-1), 6)],
    move: addMonths,
  },
};
const LOOK_AGAIN_MS = 20_000;
const LOCKING_IN_MS = 3_000;

let view = 'week';
/** A date within what is shown. Empty until the server said what today is. */
let date = '';
/** The last answer of the server, and its text, so that nothing is drawn again without need. */
let last = null;
let drawn = '';
let timer;

const line = messageLine();
const title = make('h2', {});
const shown = make('div', { id: 'schedule' });
const switches = Object.entries(VIEWS).map(([key, { name }]) => make('button', { type: 'button', onclick: () => go(key, dayToKeep()) }, name));
const [before, now, after] = [
  make('button', { type: 'button', onclick: () => go(view, VIEWS[view].move(date, -1)) }, '‹'),
  make('button', { type: 'button', onclick: () => go(view, last.today) }, 'Today'),
  make('button', { type: 'button', onclick: () => go(view, VIEWS[view].move(date, 1)) }, '›'),
];
const copy = make('button', { type: 'button', onclick: () => (view === 'day' ? act.copyDay(date) : act.copyWeek(mondayOf(date))) });
const lock = make('button', { type: 'button', className: 'main', onclick: () => act.lockIn(...lockDates(), lock) });
const bar = lockInBar(refresh);
bar.append(...bar.parts);

const act = {
  add: (date, start, end) => openBlockForm({ date, start, end }, last.shows, changed),
  open: (block) => openBlockForm(block, last.shows, changed),
  copyDay: (date) => openCopyDay(date, last.today, changed),
  copyWeek: (monday) => openCopyWeek(monday, last.today, changed),
  showDay: (date) => go('day', date),
  showWeek: (monday) => go('week', monday),
  lockIn: (from, to, button = lock) =>
    run(button, line, async () => {
      await post('/api/lock-in', { from, to });
      line.say('');
      await refresh();
    }),
};

document.querySelector('#calendar').append(
  make(
    'div',
    { className: 'toolbar' },
    make('div', { role: 'group', ariaLabel: 'View', className: 'joined' }, ...switches),
    make('div', { role: 'group', ariaLabel: 'Move', className: 'joined' }, before, now, after),
    title,
    copy,
    lock,
  ),
  line,
  bar,
  shown,
);

addEventListener('hashchange', () => readAddress() && refresh());
addEventListener('visibilitychange', () => document.hidden || refresh());
// The hours of a week fill the window below whatever stands above them.
new ResizeObserver(() => shown.style.setProperty('--above', `${shown.offsetTop}px`)).observe(document.body);
readAddress();
refresh();

function readAddress() {
  const [, key, day] = /^#(week|day|month)\/(2\d{3}-\d\d-\d\d)$/.exec(location.hash) ?? [];
  if (!key || Number.isNaN(Date.parse(day))) return false;
  [view, date] = [key, day];
  return true;
}

/** The address changes, and with it what is shown, so that the browser's own Back works. */
function go(to, day) {
  const address = `#${to}/${to === 'month' ? firstOfMonth(day) : to === 'week' ? mondayOf(day) : day}`;
  line.say('');
  if (address === location.hash) refresh();
  else location.hash = address;
}

/** Where another view begins: today when it is shown now, else the first day. */
function dayToKeep() {
  const [from, to] = VIEWS[view].dates(date);
  return from <= last.today && last.today <= to ? last.today : date;
}

function lockDates() {
  if (view !== 'month') return VIEWS[view].dates(date);
  return [firstOfMonth(date), addDays(addMonths(date, 1), -1)];
}

async function changed(text) {
  line.say(text, 'good');
  await refresh();
}

/** Asks the server and draws what is new. */
async function refresh() {
  clearTimeout(timer);
  try {
    // The server says what today is, so the first time it is asked twice.
    if (!date) date = (await get('/api/blocks?to=2000-01-01')).today;
    const asked = `${view} ${date}`;
    const [from, to] = VIEWS[view].dates(date);
    const answer = await get(`/api/blocks?from=${from}&to=${to}`);
    // Something else was chosen meanwhile, which asks for itself.
    if (asked !== `${view} ${date}`) return;
    last = answer;
    draw();
  } catch (error) {
    line.say(error.message, 'bad');
  }
  clearTimeout(timer);
  timer = setTimeout(() => (document.hidden ? null : refresh()), last?.lockIn.running ? LOCKING_IN_MS : LOOK_AGAIN_MS);
}

function draw() {
  bar.update(last);
  title.textContent = VIEWS[view].title(date);
  Object.keys(VIEWS).forEach((key, at) => (switches[at].ariaPressed = String(key === view)));
  const { name } = VIEWS[view];
  before.ariaLabel = `${name} before`;
  after.ariaLabel = `Next ${name.toLowerCase()}`;
  copy.hidden = view === 'month';
  copy.textContent = `Copy ${name}…`;
  lock.textContent = `Lock In this ${name.toLowerCase()}`;
  copy.disabled = !last.blocks.some((block) => (view === 'day' ? block.date === date : block.date >= mondayOf(date)));

  const text = JSON.stringify([view, date, last.today, last.time, last.blocks]);
  if (text === drawn) return;
  drawn = text;
  const focused = document.activeElement?.id;
  if (view === 'month') shown.replaceChildren(monthTable({ ...last, date }, act));
  else {
    const [from, to] = VIEWS[view].dates(date);
    shown.replaceChildren(dayGrid({ ...last, dates: datesFrom(from, daysBetween(from, to) + 1) }, act, view === 'day'));
  }
  // What had the focus was drawn anew.
  if (focused && document.activeElement === document.body) document.getElementById(focused)?.focus();
}
