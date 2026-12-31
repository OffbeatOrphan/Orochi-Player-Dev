// The panel beside the week: when a show is on. For a new one and for a block that is there.
import { episodeMark, lockWords, looksAgain, timesOf } from './block-words.js';
import { addDays, datesFrom, daysBetween, daysName, minutesOf, spanOf, timeAt, weekday, weekName } from './dates.js';
import { choices, get, icon, make, messageLine, onTheClock, post, run } from './page.js';
import { poster } from './poster.js';
import { firstFree, inTheWay, usualStart } from './times.js';

const DAY = 24 * 60;
const LENGTHS = [
  ['episode', '1 episode'],
  [60, '1 hour'],
  [120, '2 hours'],
  [180, '3 hours'],
  ['until', 'Until…'],
];

/**
 * `week` gives what is on: `{ monday, day, blocks, today, time }`, where `day` is the one day that is shown, or null.
 * `on` has what the panel tells: `change()` when the preview is another one, `done(text, undo)` when the schedule was
 * changed, `choose()` when another show is wanted, and `close()`.
 */
export function showPanel(place, week, on) {
  /** What is filled in. `block` is the one that is changed, null for a new one. */
  let draft = null;
  /** What the last show got, which the next one begins with. */
  const habit = { days: null, length: 60 };

  const art = make('div', { className: 'panel-poster' });
  const name = make('h2', { id: 'panel-name' });
  const about = messageLine();
  const standing = make('div', { className: 'standing' });
  const change = make('button', { type: 'button', className: 'link', onclick: () => on.choose() }, 'Choose another show');
  const close = make('button', { type: 'button', className: 'round-button', ariaLabel: 'Close', title: 'Close', onclick: () => shut() }, icon('close'));

  const weekLine = make('span', { className: 'quiet' });
  const days = choices('Days', Array.from({ length: 7 }, (_, at) => [at, '']), (at) => toggle(dayAt(at)));
  const sets = choices('Several days', [['all', 'All days'], ['week', 'Weekdays']], (which) => pickDays(which));
  const start = make('input', { type: 'time', name: 'start', required: true, step: 300 });
  const lengths = choices('How long', LENGTHS, (length) => pickLength(length));
  const until = make('input', { type: 'time', name: 'end', step: 300 });
  const untilLabel = make('label', { className: 'until' }, 'Ends at', until);
  const fits = make('p', { className: 'quiet' });
  const mustSee = make('input', { type: 'checkbox', name: 'mustSee' });

  const trouble = make('p', { className: 'bad', id: 'panel-trouble', role: 'status' });
  const instead = make('button', { type: 'button', className: 'second-button' });
  const left = make('p', { className: 'quiet' });
  const send = make('button', { className: 'main-button' });
  const remove = make('button', { type: 'button', className: 'danger', onclick: takeOff }, 'Take it off');
  const line = messageLine();

  const form = make(
    'form',
    { onsubmit: (event) => (event.preventDefault(), save()) },
    make('div', { className: 'part' }, make('h3', {}, 'Which days ', weekLine), days, sets),
    make('div', { className: 'part' }, make('label', { className: 'starts' }, 'Starts at', start)),
    make('div', { className: 'part' }, make('h3', {}, 'How long'), lengths, untilLabel, fits),
    make(
      'label',
      { className: 'part tick' },
      mustSee,
      make('span', {}, make('b', {}, 'Must-See'), make('span', { className: 'quiet' }, 'If the TV was off all through it, one episode plays first when the TV is turned on later that day.')),
    ),
    make('div', { className: 'part' }, trouble, instead, left, send, remove, line),
  );
  place.append(close, make('div', { className: 'panel-head' }, art, make('div', {}, name, about, change)), standing, form);
  place.setAttribute('aria-labelledby', name.id);
  place.addEventListener('keydown', (event) => event.key === 'Escape' && (event.stopPropagation(), shut()));

  start.oninput = () => {
    if (!start.value) return;
    draft.start = minutesOf(start.value);
    draft.isStartChosen = true;
    draw();
  };
  until.oninput = () => {
    if (!until.value) return;
    draft.end = until.value;
    draw();
  };
  mustSee.onchange = () => draw();

  const dayAt = (at) => addDays(week().monday, at);
  const isPast = (date) => date < week().today;
  const others = () => week().blocks.filter(({ id }) => id !== draft.block?.id);

  /** In minutes. The length of one episode is only known once the site with the shows said it. */
  function minutes() {
    if (draft.length === 'episode') return oneEpisode(draft.info) ?? 30;
    if (draft.length !== 'until') return draft.length;
    const long = minutesOf(draft.end) - draft.start;
    return long > 0 ? long : long + DAY;
  }

  /** The dates that are chosen, and which of them would be over already. */
  function dates() {
    const { today, time } = week();
    const all = [...draft.dates].sort();
    const isOver = (date) => date < today || (date === today && draft.start + minutes() <= minutesOf(time));
    return { all, open: all.filter((date) => !isOver(date)), over: all.filter(isOver) };
  }

  /** The first time that is free. Today counts only on its own: with other days, those decide. */
  function settle() {
    if (draft.isStartChosen) return;
    const { blocks, today, time } = week();
    const later = [...draft.dates].filter((date) => date > today);
    const on = later.length ? later : [...draft.dates];
    const now = later.length ? 0 : Math.ceil(minutesOf(time) / 5) * 5;
    const from = Math.max(usualStart(blocks, on), now);
    draft.start = firstFree(others(), on, minutes(), from) ?? firstFree(others(), on, minutes(), now) ?? Math.min(from, DAY - 5);
  }

  function draw() {
    if (!draft) return;
    settle();
    const { monday, blocks } = week();
    const { show, block, info } = draft;
    const long = minutes();
    const { all, open, over } = dates();
    const end = draft.start + long;
    const taken = inTheWay(others(), open, draft.start, long);

    name.textContent = show.name;
    if (draft.problem) about.say(draft.problem, 'bad');
    else about.say([show.year, info && `${count(info.episodes.length, 'episode')} of about ${info.minutes} minutes`].filter(Boolean).join(', '));
    weekLine.textContent = weekName(monday);
    days.buttons.forEach((button, at) => {
      const date = dayAt(at);
      button.textContent = weekday(date).slice(0, 3);
      button.ariaLabel = weekday(date);
      button.disabled = isPast(date);
    });
    days.press((at) => draft.dates.has(dayAt(at)));
    sets.press((which) => {
      const wanted = setOf(which);
      return wanted.length === all.length && wanted.every((date) => draft.dates.has(date));
    });
    if (document.activeElement !== start || !draft.isStartChosen) start.value = timeAt(draft.start);
    if (document.activeElement !== until) until.value = timeAt(end);
    untilLabel.hidden = draft.length !== 'until';
    lengths.press((length) => length === draft.length);
    const each = info && Math.ceil(long / (info.minutes + info.breakMinutes));
    fits.textContent = info ? `Room for ${each === 1 ? '1 episode' : `about ${each} episodes`}, ${onTheClock(timeAt(draft.start))} to ${onTheClock(timeAt(end))}.` : '';

    const problem = problemOf(all, open, taken);
    trouble.textContent = problem;
    const free = taken.length ? firstFree(others(), open, long, draft.start) : null;
    instead.hidden = free === null;
    if (free !== null) {
      instead.textContent = `Start at ${onTheClock(timeAt(free))} instead`;
      instead.onclick = () => {
        Object.assign(draft, { start: free, end: timeAt(free + long), isStartChosen: true });
        draw();
        send.focus();
      };
    }
    left.textContent = open.length && over.length ? `${capital(daysName(over))} at that time is over already, so it is left out.` : '';
    send.textContent = words(open.length ? open : all, end);
    send.setAttribute('aria-disabled', String(problem !== ''));
    remove.hidden = !block;
    if (block) standing.replaceChildren(...tellBlock(blocks.find(({ id }) => id === block.id) ?? block));
    on.change();
  }

  function problemOf(all, open, taken) {
    if (!all.length) return 'Choose at least one day.';
    if (!open.length) return 'That time is over already.';
    if (!taken.length) return '';
    const [first] = taken;
    const more = new Set(taken.map(({ showId }) => showId)).size - 1;
    const when = `${weekday(first.date)}, ${timesOf(first)}`;
    return more ? `Taken: ${first.show} is on ${when}, and ${count(more, 'other show')} too.` : `Taken: ${first.show} is on ${when}.`;
  }

  /** What the large button does, in words. */
  function words(open, end) {
    const { block, show } = draft;
    const times = `${onTheClock(timeAt(draft.start))} to ${onTheClock(timeAt(end))}`;
    if (!open.length) return 'Choose a day';
    if (!block) return `Add to ${daysName(open)}, ${times}`;
    if (!open.includes(block.date)) return `Move to ${daysName(open)}, ${times}`;
    const more = open.filter((date) => date !== block.date);
    const isNewTime = times !== `${onTheClock(block.start)} to ${onTheClock(block.end)}`;
    const own = show.id !== block.showId ? `Change to ${show.name}` : isNewTime ? `Change to ${times}` : mustSee.checked !== block.mustSee ? 'Save' : '';
    if (!more.length) return own || 'Keep it as it is';
    return own ? `${own}, and copy to ${daysName(more)}` : `Copy to ${daysName(more)}`;
  }

  function save() {
    const { block, show } = draft;
    const { all, open } = dates();
    const end = draft.start + minutes();
    if (trouble.textContent) return (instead.hidden ? start : instead).focus();
    if (send.textContent === 'Keep it as it is') return shut();
    return run(send, line, async () => {
      line.say('');
      const { undo } = await post('/api/blocks', {
        id: block?.id,
        showId: show.id,
        dates: open,
        start: timeAt(draft.start),
        end: timeAt(end),
        mustSee: mustSee.checked,
      });
      if (!block) {
        habit.days = all.map((date) => daysBetween(week().monday, date));
        habit.length = draft.length;
      }
      shut();
      on.done(`${block ? 'Saved' : 'Added'}: ${show.name}, ${daysName(open)}, ${onTheClock(timeAt(draftStart(open)))}.`, undo);
      function draftStart() {
        return end - (end - start0);
      }
    });
  }

  function takeOff() {
    const { block } = draft;
    return run(remove, line, async () => {
      const { undo } = await post('/api/blocks/remove', { id: block.id });
      shut();
      on.done(`Taken off: ${block.show}, ${weekday(block.date)}, ${onTheClock(block.start)}.`, undo);
    });
  }
}
