// Copying a day or a week to other dates. What is there is replaced, which Undo takes back.
import { addDays, datesFrom, mondayOf, shortDay, weekday, weekName } from './dates.js';
import { weekWords } from './month.js';
import { dayName, get, icon, make, messageLine, post, run } from './page.js';

/** Choose the days a day is copied to. `done` gets a line that tells what was done, and what takes it back. */
export const copyDay = (date, today, done) =>
  open(today, done, {
    path: '/api/copy-day',
    from: date,
    title: `Copy ${dayName(date)}`,
    weeks: 5,
    fields: dayFields,
    where: (dates) => (dates.length > 2 ? `${dates.length} days` : dates.map(dayName).join(' and ')),
  });

/** The same for a week. The next one is ticked already. */
export const copyWeek = (monday, today, done) =>
  open(today, done, {
    path: '/api/copy-week',
    from: monday,
    title: `Copy the week of ${weekName(monday)}`,
    weeks: 8,
    fields: weekFields,
    where: (mondays) => (mondays.length > 2 ? `${mondays.length} weeks` : mondays.map((own) => `the week of ${weekName(own)}`).join(' and ')),
  });

function open(today, done, { path, from, title, weeks, fields, where }) {
  const line = messageLine();
  const dates = make('div', {});
  const form = make(
    'form',
    { onsubmit: (event) => (event.preventDefault(), copy()) },
    dates,
    make('p', { className: 'quiet' }, 'What is on there now is replaced.'),
    make('button', { className: 'main-button' }, 'Copy'),
  );
  const heading = make('h2', { id: 'copy-title' }, title);
  const close = make('button', { type: 'button', className: 'round-button close', ariaLabel: 'Close', title: 'Close', onclick: () => dialog.close() }, icon('close'));
  const dialog = make('dialog', { onclose: () => dialog.remove() }, close, heading, form, line);
  dialog.setAttribute('aria-labelledby', heading.id);
  // A click beside it closes it, as Esc does.
  dialog.setAttribute('closedby', 'any');
  document.body.append(dialog);
  dialog.showModal();
  void run(form, line, fill);

  async function fill() {
    const first = mondayOf(today);
    const end = addDays(from > first ? mondayOf(from) : first, weeks * 7);
    const mondays = [];
    for (let monday = first; monday <= end; monday = addDays(monday, 7)) mondays.push(monday);
    const { blocks } = await get(`/api/blocks?from=${first}&to=${addDays(end, 6)}`);
    dates.replaceChildren(fields(mondays, blocks, from, today));
    dates.querySelector('input:enabled')?.focus();
  }

  function copy() {
    const to = [...form.querySelectorAll('input:checked')].map(({ value }) => value);
    if (!to.length) return line.say('Choose at least one.', 'bad');
    line.say('');
    return run(form, line, async () => {
      let answer = await post(path, { from, to });
      // The server first names what is in the way, and takes it off only when it is told so.
      const gone = answer.instead.length;
      if (gone) answer = await post(path, { from, to, replace: answer.instead.map(({ id }) => id) });
      dialog.close();
      done(`Copied to ${where(to)}.${gone ? ` ${gone} ${gone === 1 ? 'block' : 'blocks'} there went.` : ''}`, answer.undo);
    });
  }
}

/** The weeks below each other, a box for each day. The name of a weekday ticks all of them. */
function dayFields(mondays, blocks, from, today) {
  const box = (date) => {
    const count = blocks.filter((block) => block.date === date).length;
    const words = date === from ? 'this day' : count ? `${count} ${count === 1 ? 'show' : 'shows'}` : '';
    const input = make('input', { type: 'checkbox', value: date, disabled: date < today || date === from });
    return make('td', {}, make('label', { className: 'tick' }, input, make('span', {}, shortDay(date), ' ', make('small', {}, words))));
  };
  const tickAll = (at) => {
    const boxes = [...table.querySelectorAll(`td:nth-child(${at + 1}) input:enabled`)];
    const isOn = boxes.some((input) => !input.checked);
    for (const input of boxes) input.checked = isOn;
  };
  const names = datesFrom(mondays[0], 7)
    .map(weekday)
    .map((name, at) =>
      make('th', { scope: 'col' }, make('button', { type: 'button', className: 'link', title: `Every ${name}`, ariaLabel: `Every ${name}`, onclick: () => tickAll(at) }, name.slice(0, 3))),
    );
  const table = make(
    'table',
    { className: 'dates' },
    make('caption', {}, 'Tick the days to copy it to. The name of a weekday ticks all of them.'),
    make('thead', {}, make('tr', {}, ...names)),
    make('tbody', {}, ...mondays.map((monday) => make('tr', {}, ...datesFrom(monday, 7).map(box)))),
  );
  return table;
}

function weekFields(mondays, blocks, from) {
  const field = (monday) => {
    const own = blocks.filter(({ date }) => date >= monday && date <= addDays(monday, 6));
    const filled = new Set(own.map(({ date }) => date)).size;
    const words = weekWords(filled, own).map(([text], at) => (at ? text.toLowerCase() : text)).join(', ');
    const input = make('input', { type: 'checkbox', value: monday, checked: monday === addDays(from, 7) });
    return make('label', { className: 'tick' }, input, make('span', {}, `${weekName(monday)} `, make('small', {}, words)));
  };
  return make('fieldset', { className: 'weeks' }, make('legend', {}, 'Tick the weeks to copy it to.'), ...mondays.filter((monday) => monday !== from).map(field));
}
