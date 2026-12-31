// "Build my week", its first step: the shows of the week, their marks, and the hours. The week itself is the second.
import { minutesOf, timeAt } from './dates.js';
import { choices, icon, make } from './page.js';
import { changePlan, changeShow, EVERY_DAY, isPicked, leaveOut, onPlan, pickShow, planNow, starButton } from './plan.js';
import { poster } from './poster.js';
import { onNet, ringButton } from './safety-net.js';

const MUST_WATCH = 'Must-watch: on at a time you set';
const WEEKDAYS = [0, 1, 2, 3, 4];
const NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** `build` runs once the shows and the hours are chosen. */
export function weekBuilder(chooser, build) {
  const tray = make('ul', { className: 'tray' });
  const times = make('ul', { className: 'must-watch' });
  const meaning = make(
    'p',
    { className: 'meaning quiet' },
    make('span', {}, icon('star'), 'Favorite: in the peak hours, and more often'),
    make('span', {}, icon('clock'), 'Must-watch: at a time you set'),
    make('span', {}, icon('ring'), 'Safety net: when nothing is on, or a show will not play'),
  );
  const hour = (name, label) => {
    const input = make('input', { type: 'time', name, required: true, step: 300, onchange: () => input.value && changePlan({ [name]: input.value }) });
    return [input, make('label', {}, label, input)];
  };
  const [from, fromLabel] = hour('from', 'The TV is watched from');
  const [to, toLabel] = hour('to', 'to');
  const [peakFrom, peakFromLabel] = hour('peakFrom', 'Peak hours from');
  const [peakTo, peakToLabel] = hour('peakTo', 'to');
  const inARow = choices('Each time', [[1, '1 episode'], [2, '2 in a row'], [3, '3 in a row']], (count) => changePlan({ inARow: count }));
  const go = make('button', { type: 'button', className: 'main-button', onclick: () => build() }, 'Show me the week');
  const noNet = make('p', { className: 'quiet' }, 'No safety net yet: click the life ring on a show, and there is always something on.');
  const foot = make('div', { className: 'build-foot' }, make('div', { className: 'hours-row' }, fromLabel, toLabel, peakFromLabel, peakToLabel, make('span', { className: 'each-time' }, make('b', {}, 'Each time'), inARow)), go, noNet);

  onPlan(draw);
  onNet((net) => (noNet.hidden = net.length > 0));

  function draw() {
    const plan = planNow();
    const focused = document.activeElement?.id;
    tray.replaceChildren(...plan.shows.map(pick));
    // Not while somebody types a time there.
    if (!times.contains(document.activeElement) || document.activeElement.type !== 'time') {
      times.replaceChildren(...plan.shows.filter(({ mustWatch }) => mustWatch).map(timeOf));
    }
    if (focused && document.activeElement === document.body) document.getElementById(focused)?.focus();
    meaning.hidden = !plan.shows.length;
    for (const [name, input] of Object.entries({ from, to, peakFrom, peakTo })) {
      if (document.activeElement !== input) input.value = plan[name];
    }
    inARow.press((count) => count === plan.inARow);
    go.disabled = !plan.shows.length;
    chooser.mark();
  }

  function pick(show) {
    const { id, name, mustWatch } = show;
    const clock = make(
      'button',
      {
        type: 'button',
        id: `clock-${id}`,
        className: 'mark clock',
        title: MUST_WATCH,
        ariaLabel: `${name}: ${MUST_WATCH}`,
        ariaPressed: String(mustWatch !== null),
        onclick: () => changeShow(id, { mustWatch: mustWatch ? null : { start: freeStart(), days: EVERY_DAY } }),
      },
      icon('clock'),
    );
    const out = make('button', { type: 'button', className: 'out', title: `Leave ${name} out`, ariaLabel: `Leave ${name} out`, onclick: () => leaveOut(id) }, icon('close'));
    const [star, ring] = [starButton(show), ringButton(show)];
    star.id = `star-${id}`;
    ring.id = `ring-${id}`;
    return make('li', {}, poster(show), out, make('span', { className: 'marks' }, star, clock, ring), make('span', { className: 'card-name', title: name }, name));
  }

  /** After the last must-watch show, or when the day begins. */
  function freeStart() {
    const taken = planNow().shows.filter(({ mustWatch }) => mustWatch).map(({ mustWatch }) => minutesOf(mustWatch.start) + 60);
    return timeAt(Math.max(minutesOf(planNow().from), ...taken));
  }

  function timeOf({ id, name, mustWatch }) {
    const change = (more) => changeShow(id, { mustWatch: { ...mustWatch, ...planNow().shows.find((show) => show.id === id).mustWatch, ...more } });
    const start = make('input', { type: 'time', id: `time-${id}`, required: true, step: 300, value: mustWatch.start, ariaLabel: `${name} is on at`, onchange: () => start.value && change({ start: start.value }) });
    const isSame = (days) => days.length === mustWatch.days.length && days.every((day) => mustWatch.days.includes(day));
    const sets = choices(`${name}: several days`, [['all', 'Every day'], ['week', 'Weekdays']], (which) => change({ days: which === 'all' ? EVERY_DAY : WEEKDAYS }));
    sets.press((which) => isSame(which === 'all' ? EVERY_DAY : WEEKDAYS));
    const days = choices(`${name}: days`, NAMES.map((text, day) => [day, text]), (day) => {
      const chosen = mustWatch.days.includes(day) ? mustWatch.days.filter((other) => other !== day) : [...mustWatch.days, day].sort();
      if (chosen.length) change({ days: chosen });
    });
    days.press((day) => mustWatch.days.includes(day));
    [...sets.buttons, ...days.buttons].forEach((button, at) => (button.id = `day-${id}-${at}`));
    return make('li', {}, icon('clock'), make('b', {}, name), make('label', {}, 'at', start), sets, days);
  }

  return {
    open() {
      draw();
      chooser.ask({
        title: 'Pick the shows for the week',
        pick: (show) => (isPicked(show.id) ? leaveOut(show.id) : pickShow(show)),
        isPicked,
        parts: [tray, times, meaning],
        foot: [foot],
      });
    },
  };
}
