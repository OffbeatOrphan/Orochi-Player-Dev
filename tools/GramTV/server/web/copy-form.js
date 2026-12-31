// Copy Day and Copy Week: choose the dates, see what would go, and copy.
import { addDays, datesFrom, mondayOf, shortDay, weekday, weekName } from './dates.js';
import { dayName, get, make, messageLine, onTheClock, post, run } from './page.js';
import { weekWords } from './month.js';

const WEEKS_AHEAD = 8;

export const openCopyDay = (date, today, done) =>
  open({ path: '/api/copy-day', from: date, title: `Copy ${dayName(date)}`, weeks: 5, choices: dayChoices }, today, done);

export const openCopyWeek = (monday, today, done) =>
  open({ path: '/api/copy-week', from: monday, title: `Copy the week of ${weekName(monday)}`, weeks: WEEKS_AHEAD, choices: weekChoices }, today, done);

function open({ path, from, title, weeks, choices }, today, done) {
  const line = messageLine();
  const dates = make('div', {}, 'Looking at the schedule…');
  const send = make('button', { className: 'main', disabled: true }, 'Copy');
  const form = make(
    'form',
    {
      onsubmit(event) {
        event.preventDefault();
        copy();
      },
    },
    dates,
    make('div', { className: 'buttons' }, send, make('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel')),
  );
  const heading = make('h2', { id: 'copy-form-title' }, title);
  const asked = make('div', {});
  const dialog = make('dialog', { onclose: () => dialog.remove() }, heading, form, asked, line);
  dialog.setAttribute('aria-labelledby', heading.id);
  document.body.append(dialog);
  dialog.showModal();
  void run(form, line, fill);

  async function fill() {
    const first = mondayOf(today);
    const start = from > first ? mondayOf(from) : first;
    const mondays = [];
    for (let monday = first; monday <= addDays(start, weeks * 7); monday = addDays(monday, 7)) mondays.push(monday);
    const { blocks } = await get(`/api/blocks?from=${first}&to=${addDays(mondays.at(-1), 6)}`);
    dates.replaceChildren(choices(mondays, blocks, from, today));
    dates.querySelector('input:enabled')?.focus();
  }

  function copy(replace) {
    const to = [...form.querySelectorAll('input:checked')].map(({ value }) => value);
    if (!to.length) return line.say('Choose at least one.', 'bad');
    line.say('');
    return run(dialog, line, async () => {
      const { copied, instead } = await post(path, { from, to, replace });
      if (instead.length) return ask(instead);
      dialog.close();
      const places = to.map(path === '/api/copy-day' ? dayName : (monday) => `the week of ${weekName(monday)}`);
      done(`Copied to ${places.length > 3 ? `${places.length} ${path === '/api/copy-day' ? 'days' : 'weeks'}` : places.join(' and ')}: ${copied} ${copied === 1 ? 'block' : 'blocks'}.`);
    });
  }

  function ask(blocks) {
    form.hidden = true;
    const days = Map.groupBy(blocks, ({ date }) => date);
    const back = make('button', { type: 'button', onclick: goBack }, 'Go back');
    asked.replaceChildren(
      make('p', { role: 'alert' }, make('b', {}, `This takes off ${blocks.length} ${blocks.length === 1 ? 'block' : 'blocks'} first:`)),
      make(
        'ul',
        { className: 'instead', tabIndex: 0, ariaLabel: 'What is taken off' },
        ...[...days].map(([date, those]) =>
          make('li', {}, make('b', {}, dayName(date)), ...those.map((block) => make('p', {}, describe(block)))),
        ),
      ),
      make(
        'div',
        { className: 'buttons' },
        make('button', { type: 'button', className: 'danger', onclick: () => copy(blocks.map(({ id }) => id)) }, 'Take them off and copy'),
        back,
      ),
    );
    back.focus();
  }

  function goBack() {
    asked.replaceChildren();
    form.hidden = false;
    dates.querySelector('input:enabled')?.focus();
  }
}

const describe = ({ show, start, end, lock }) =>
  `${onTheClock(start)} to ${onTheClock(end)}: ${show}${lock === 'locked' ? ', locked in' : ''}`;

/** The weeks below each other, a box for each day. The name of a weekday ticks all of them. */
function dayChoices(mondays, blocks, from, today) {
  const box = (date) => {
    const count = blocks.filter((block) => block.date === date).length;
    const input = make('input', { type: 'checkbox', value: date, disabled: date < today || date === from });
    input.dataset.weekday = weekday(date);
    const words = date === from ? 'this day' : count ? `${count} ${count === 1 ? 'show' : 'shows'}` : '';
    return make('td', {}, make('label', { className: 'tick' }, input, make('span', {}, shortDay(date), ' ', make('small', {}, words))));
  };
  const tickAll = (name) => {
    const boxes = [...table.querySelectorAll('input:enabled')].filter((input) => input.dataset.weekday === name);
    const on = boxes.some((input) => !input.checked);
    for (const input of boxes) input.checked = on;
  };
  const table = make(
    'table',
    { className: 'dates' },
    make('caption', {}, 'Tick the days to copy it to. A weekday’s name ticks all of them.'),
    make(
      'thead',
      {},
      make('tr', {}, ...datesFrom(mondays[0], 7).map(weekday).map((name) =>
        make('th', { scope: 'col' }, make('button', { type: 'button', ariaLabel: `Every ${name}`, onclick: () => tickAll(name) }, name.slice(0, 3))),
      )),
    ),
    make('tbody', {}, ...mondays.map((monday) => make('tr', {}, ...datesFrom(monday, 7).map(box)))),
  );
  return table;
}

function weekChoices(mondays, blocks, from) {
  return make(
    'fieldset',
    { className: 'weeks' },
    make('legend', {}, 'Tick the weeks to copy it to.'),
    ...mondays
      .filter((monday) => monday !== from)
      .map((monday) => {
        const days = datesFrom(monday, 7);
        const own = blocks.filter(({ date }) => days.includes(date));
        const filled = new Set(own.map(({ date }) => date)).size;
        const words = weekWords(filled, own).map(([text], at) => (at ? text.toLowerCase() : text)).join(', ');
        return make(
          'label',
          { className: 'tick' },
          make('input', { type: 'checkbox', value: monday }),
          make('span', {}, `${weekName(monday)} `, make('small', {}, words)),
        );
      }),
  );
}
