// The panel beside the week. For a show that was just picked: when it is on, and then one large button. For a block
// that is there: everything counts at once.
import { episodeMark, lockWords, timesOf } from './block-words.js';
import { addDays, daysBetween, daysName, minutesOf, spanOf, timeAt, weekday, weekName } from './dates.js';
import { closed, opened } from './layers.js';
import { choices, get, icon, make, messageLine, onTheClock } from './page.js';
import { starButton } from './plan.js';
import { poster } from './poster.js';
import { ringButton } from './safety-net.js';
import { firstFree, inTheWay, usualLength, usualStart } from './times.js';

const DAY = 24 * 60;
const LENGTHS = [['episode', '1 episode'], [60, '1 hour'], [120, '2 hours'], [180, '3 hours'], ['until', 'Until…']];
const SETS = { all: [0, 1, 2, 3, 4, 5, 6], week: [0, 1, 2, 3, 4] };
const MUST_WATCH = 'Must-watch: when the TV was off all through it, one episode plays first when the TV is turned on that day';
/** How long the keys of a time field must rest before a block moves. */
const REST_MS = 700;

/**
 * `week()` gives what is on: `{ monday, day, blocks, today, time }`; `day` is the one day that is shown, or null. `on`
 * has what the panel needs: `change(put, remove, text)`, `preview()` when that changed, `another()` for a click on
 * "Another show", `removeShow(show, to)` for all of its blocks up to a date, or for good without one, and `shut()`.
 */
export function makePanel(place, week, on) {
  /** `{ show, info, block, days, start, isStartChosen, length, end, mustSee, isForAll }`, null while it is closed. */
  let draft = null;
  /** What the last show got, for the next one. */
  const habit = { days: null, length: 'episode' };
  let waiting;
  /** While a new show is on its way to the schedule, the panel stays as it was. */
  let isSending = false;

  const art = make('div', { className: 'panel-poster' });
  const name = make('h2', { id: 'panel-name' });
  const about = messageLine();
  const openShow = make('button', { type: 'button', className: 'second-button show-open-btn', onclick: () => draft && on.openShow(draft.show, draft.block) }, 'Seasons & episodes');
  const pickedBox = make('div', { className: 'picked-box', hidden: true });
  const marks = make('div', { className: 'panel-marks' });
  const standing = make('div', { className: 'standing' });
  const mustSee = make('button', { type: 'button', className: 'mark clock', title: MUST_WATCH, onclick: () => touch({ mustSee: !draft.mustSee }) }, icon('clock'), 'Must-watch');
  const scope = choices('Which of them change', [[false, ''], [true, '']], (isForAll) => ((draft.isForAll = isForAll), draw()));
  const weekLine = make('span', { className: 'quiet' });
  const days = choices('Days', SETS.all.map((at) => [at, '']), pressDay);
  const sets = choices('Several days', [['all', 'All days'], ['week', 'Weekdays']], (which) => pressSet(SETS[which]));
  const start = make('input', { type: 'time', name: 'start', required: true, step: 300 });
  const lengths = choices('How long', LENGTHS, (length) => touch({ length, end: timeAt(draft.start + minutes()) }));
  const until = make('input', { type: 'time', name: 'end', step: 300 });
  const untilLabel = make('label', {}, 'to', until);
  const fits = make('p', { className: 'quiet' });
  const trouble = make('p', { className: 'bad', role: 'status' });
  const instead = make('button', { type: 'button', className: 'second-button' });
  const add = make('button', { type: 'button', className: 'main-button', onclick: put });
  const paint = make('p', { className: 'quiet' }, 'Or click or drag in the week, as often as you like.');
  const another = make('button', { type: 'button', className: 'second-button', onclick: () => on.another(draft.block) }, 'Another show');
  const removeText = make('span', {});
  const remove = make('button', { type: 'button', className: 'second-button take-off', onclick: takeOff }, icon('close'), removeText);
  const everywhere = make('details', { className: 'everywhere' });

  const panelHead = make('div', { className: 'panel-head', title: 'See seasons and episodes', onclick: () => draft && on.openShow(draft.show, draft.block) }, art, make('div', {}, name, about));

  place.append(
    make('button', { type: 'button', className: 'round-button close', ariaLabel: 'Close', title: 'Close', onclick: () => shut() }, icon('close')),
    panelHead,
    openShow,
    pickedBox,
    // First what is looked for most: how to be rid of it.
    make('div', { className: 'panel-first' }, remove, another),
    everywhere,
    marks,
    standing,
    scope,
    make('div', { className: 'part' }, make('h3', {}, 'Which days ', weekLine), days, sets),
    make('div', { className: 'part' }, make('div', { className: 'hours-row' }, make('label', {}, 'Starts at', start), untilLabel), lengths, fits),
    trouble,
    instead,
    add,
    paint,
  );

  start.oninput = () => start.value && touch({ start: minutesOf(start.value), isStartChosen: true }, REST_MS);
  until.oninput = () => until.value && touch({ end: until.value }, REST_MS);
  for (const input of [start, until]) {
    input.onkeydown = (event) => {
      if (event.key !== 'Enter') return;
      if (!draft.block) put();
      else save();
    };
  }

  const dayAt = (at) => addDays(week().monday, at);
  /** The same show at the same time on the days of this week: they are changed together or one by one. */
  function alike() {
    const { block } = draft;
    const last = dayAt(6);
    return week().blocks.filter(
      ({ showId, start, end, date }) => date >= week().monday && date <= last && showId === block.showId && start === block.start && end === block.end,
    );
  }
  const mine = () => (draft.isForAll ? alike().filter(({ over }) => !over) : [draft.block]);
  const chosen = () => (draft.block ? mine().map(({ date }) => date) : draft.days.map(dayAt));
  const others = () => week().blocks.filter(({ id }) => !draft.block || !mine().some((block) => block.id === id));

  /** The usual block: one episode with the break after it, in whole half hours. */
  const episodeLength = () => (draft.info ? usualLength(draft.info) : 30);

  function minutes() {
    if (draft.length === 'episode') return episodeLength();
    if (draft.length !== 'until') return draft.length;
    const long = minutesOf(draft.end) - (draft.start % DAY);
    return long > 0 ? long : long + DAY;
  }

  function open(dates) {
    const { today, time } = week();
    return dates.filter((date) => date > today || (date === today && draft.start + minutes() > minutesOf(time))).sort();
  }

  /** The first time that is free on the chosen days. Today counts only on its own: with other days, those decide. */
  function settle() {
    if (draft.block || draft.isStartChosen) return;
    const { blocks, today, time } = week();
    const later = chosen().filter((date) => date > today);
    const dates = later.length ? later : chosen();
    const now = later.length ? 0 : Math.ceil(minutesOf(time) / 5) * 5;
    const from = Math.max(usualStart(blocks, dates), now);
    draft.start = firstFree(blocks, dates, minutes(), from) ?? firstFree(blocks, dates, minutes(), now) ?? Math.min(from, DAY - 5);
  }

  function draw() {
    if (!draft || !week().blocks) return;
    settle();
    const { show, block, info } = draft;
    const long = minutes();
    const end = draft.start + long;
    const dates = open(chosen());
    const taken = inTheWay(others(), dates, draft.start, long);
    const isOver = block?.over ?? false;

    name.textContent = show.name;
    if (draft.problem) about.say(draft.problem, 'bad');
    else about.say(info ? `${info.episodes.length} ${info.episodes.length === 1 ? 'episode' : 'episodes'}${info.minutes ? ` of about ${info.minutes} minutes` : ''}` : show.year);
    mustSee.ariaPressed = String(draft.mustSee);

    weekLine.textContent = weekName(week().monday);
    const there = block ? alike().map(({ date }) => date) : chosen();
    days.buttons.forEach((button, at) => {
      button.textContent = weekday(dayAt(at)).slice(0, 3);
      button.ariaLabel = weekday(dayAt(at));
      button.disabled = dayAt(at) < week().today;
    });
    days.press((at) => there.includes(dayAt(at)));
    const can = (which) => SETS[which].map(dayAt).filter((date) => date >= week().today);
    sets.press((which) => can(which).length === there.length && can(which).every((date) => there.includes(date)));

    scope.hidden = !block || there.length < 2;
    if (block) {
      scope.buttons[0].textContent = `Only ${weekday(block.date)}`;
      scope.buttons[1].textContent = there.length === 7 ? 'Every day' : `All ${there.length} days`;
      scope.press((isForAll) => isForAll === draft.isForAll);
      standing.replaceChildren(...tell(block));
    } else standing.replaceChildren();

    openShow.textContent = block && !isOver ? 'Seasons, episodes & pick…' : 'Seasons & episodes…';
    if (block?.pick && !isOver) {
      const pickedEp = info?.episodes.find(({ season, episode }) => season === block.pick.season && episode === block.pick.episode);
      pickedBox.hidden = false;
      pickedBox.replaceChildren(
        make('span', {}, `Picked: S${block.pick.season} E${block.pick.episode}${pickedEp ? ` — ${pickedEp.title}` : ''}`),
        make('button', { type: 'button', className: 'link', onclick: () => on.clearPick(block) }, 'Clear'),
      );
    } else {
      pickedBox.hidden = true;
      pickedBox.replaceChildren();
    }

    if (document.activeElement !== start) start.value = timeAt(draft.start);
    if (document.activeElement !== until) until.value = timeAt(end);
    untilLabel.hidden = draft.length !== 'until';
    lengths.press((length) => length === draft.length);
    for (const element of [start, until, ...lengths.buttons, mustSee]) element.disabled = isOver;
    // How many fit is only said when the length of one is known.
    const each = info?.minutes ? Math.max(1, Math.round(long / (info.minutes + info.breakMinutes))) : 0;
    fits.textContent = `${each ? `${each === 1 ? '1 episode' : `About ${each} episodes`}, until` : 'Until'} ${onTheClock(timeAt(end))}.`;

    const free = taken.length ? firstFree(others(), dates, long, draft.start) : null;
    if (isOver) trouble.textContent = '';
    else if (!chosen().length) trouble.textContent = 'Choose at least one day.';
    else if (!dates.length) trouble.textContent = 'That time is over already.';
    else if (taken.length) trouble.textContent = `${taken[0].show} is on then: ${weekday(taken[0].date)}, ${timesOf(taken[0])}.`;
    else trouble.textContent = '';
    instead.hidden = free === null || isOver;
    if (free !== null) {
      instead.textContent = `Start at ${onTheClock(timeAt(free))} instead`;
      instead.onclick = () => touch({ start: free, end: timeAt(free + long), isStartChosen: true });
    }
    for (const element of [add, paint]) element.hidden = block !== null;
    for (const element of [another, remove]) element.hidden = block === null;
    add.textContent = dates.length ? `Add to ${daysName(dates)}, ${onTheClock(timeAt(draft.start))} to ${onTheClock(timeAt(end))}` : 'Add';
    add.ariaDisabled = String(trouble.textContent !== '');
    everywhere.hidden = block === null;
    removeText.textContent = block && draft.isForAll && there.length > 1 ? `Take all ${there.length} off` : 'Take it off';
    on.preview();
  }

  /** Something was chosen: it is shown at once, and a block that is there also changes at once. */
  function touch(more, rest = 0) {
    Object.assign(draft, more);
    clearTimeout(waiting);
    draw();
    if (draft.block) waiting = setTimeout(save, rest);
  }

  function save() {
    clearTimeout(waiting);
    const { block, show } = draft;
    if (trouble.textContent) return;
    const [from, to] = [timeAt(draft.start), timeAt(draft.start + minutes())];
    if (from === block.start && to === block.end && draft.mustSee === block.mustSee) return;
    const blocks = mine();
    const put = blocks.map(({ id, date, showId }) => ({ id, showId, date, start: from, end: to, mustSee: draft.mustSee }));
    // The block that is held goes along, so that the next answer of the server finds the same.
    draft.block = { ...block, start: from, end: to, mustSee: draft.mustSee };
    return on.change(put, [], `${show.name}, ${daysName(blocks.map(({ date }) => date).sort())}: ${timesOf({ start: from, end: to })}.`);
  }

  /** The large button for a show that was just picked. */
  async function put() {
    if (isSending) return;
    if (trouble.textContent) return (instead.hidden ? start : instead).focus();
    const { show, days, length } = draft;
    const dates = open(chosen());
    const [from, to] = [timeAt(draft.start), timeAt(draft.start + minutes())];
    const blocks = dates.map((date) => ({ showId: show.id, date, start: from, end: to, mustSee: draft.mustSee }));
    isSending = true;
    const isAdded = await on.change(blocks, [], `Added: ${show.name}, ${daysName(dates)}, ${timesOf({ start: from, end: to })}.`);
    isSending = false;
    if (!isAdded) return draw();
    Object.assign(habit, { days, length });
    shut();
  }

  /** On a new show it only marks the day. For a block the day gets it, or loses it, at once. */
  function pressDay(at) {
    if (!draft.block) return touch({ days: draft.days.includes(at) ? draft.days.filter((day) => day !== at) : [...draft.days, at] });
    const date = dayAt(at);
    const { showId, start, end, mustSee, show } = draft.block;
    const own = alike().find((block) => block.date === date);
    if (!own) return on.change([{ showId, date, start, end, mustSee }], [], `Added: ${show}, ${weekday(date)}, ${timesOf(draft.block)}.`);
    const left = alike().find((block) => block !== own);
    if (left && own.id === draft.block.id) draft.block = left;
    return on.change([], [own.id], `Taken off: ${show}, ${weekday(date)}.`);
  }

  function pressSet(set) {
    const free = set.filter((at) => dayAt(at) >= week().today);
    if (!draft.block) return touch({ days: free });
    const { showId, start, end, mustSee, show } = draft.block;
    const there = alike().map(({ date }) => date);
    const dates = open(free.map(dayAt)).filter((date) => !there.includes(date));
    if (dates.length) return on.change(dates.map((date) => ({ showId, date, start, end, mustSee })), [], `Added: ${show}, ${daysName(dates)}, ${timesOf(draft.block)}.`);
  }

  function takeOff() {
    const blocks = draft.isForAll ? alike() : [draft.block];
    const { show } = draft.block;
    shut();
    return on.change([], blocks.map(({ id }) => id), `Taken off: ${show}, ${daysName(blocks.map(({ date }) => date).sort())}.`);
  }

  /** Two ways to be rid of a show altogether. */
  function drawEverywhere(show) {
    const choice = (text, to) =>
      make('button', { type: 'button', className: 'second-button', onclick: () => (shut(), on.removeShow(show, to)) }, text);
    everywhere.open = false;
    everywhere.replaceChildren(
      make('summary', {}, `Remove ${show.name} everywhere…`),
      make('div', { className: 'choices' }, choice('Only this week', dayAt(6)), choice('From now on, for good', null)),
    );
  }

  function begin(show, more) {
    clearTimeout(waiting);
    draft = { show, info: null, block: null, days: [], start: 0, isStartChosen: false, length: habit.length, end: '', mustSee: false, isForAll: false, problem: '', ...more };
    const own = draft;
    place.hidden = false;
    art.replaceChildren(poster(show));
    drawEverywhere(show);
    marks.replaceChildren(starButton(show, 'Favorite'), mustSee, ringButton(show, 'Safety net'));
    // A show that was picked goes wherever somebody clicks in the week.
    // With Shift, a click on another block selects both.
    opened(place, shut, (target, { shiftKey }) =>
      draft?.block ? shiftKey && target.closest('.block') : target.closest('#schedule .line'),
    );
    // Start loading show details before draw() so an early click cannot skip the request.
    get(`/api/show?id=${encodeURIComponent(show.id)}`).then(
      (info) => {
        own.info = info;
        if (own !== draft) return;
        // A block of the usual length is one episode, whatever that is in minutes.
        if (own.block && minutes() === usualLength(info)) draft.length = 'episode';
        draw();
      },
      (error) => ((own.problem = error.message), own === draft && draw()),
    );
    draw();
  }

  function shut() {
    clearTimeout(waiting);
    draft = null;
    place.hidden = true;
    closed(place);
    on.shut();
  }

  return {
    shut,
    /** A show that was just picked. */
    pick(show) {
      const { day, monday, today } = week();
      const free = SETS.all.filter((at) => dayAt(at) >= today);
      const kept = habit.days?.filter((at) => free.includes(at)) ?? [];
      begin(show, { days: day ? [daysBetween(monday, day)] : kept.length ? kept : free.slice(0, 1) });
      add.focus();
    },
    /** A block that is there. */
    edit(block) {
      const { from, to } = spanOf(block);
      const isUsual = [60, 120, 180].includes(to - from);
      begin({ id: block.showId, name: block.show, year: block.year }, { block, start: from, length: isUsual ? to - from : 'until', end: block.end, mustSee: block.mustSee });
    },
    /** The week is another one, or something in it is. */
    update() {
      if (!draft || isSending) return;
      const { block } = draft;
      if (block) {
        const now = week().blocks.find(({ id }) => id === block.id);
        if (!now) return shut();
        draft.block = now;
      }
      draw();
    },
    /** What the picked show would do: for the week to show it before it is so. */
    get preview() {
      if (!draft || draft.block) return null;
      return { show: draft.show, dates: open(chosen()), start: draft.start, minutes: minutes(), isTaken: trouble.textContent !== '' };
    },
    /** What is held for the week: the picked show with its length, or null. */
    get picked() {
      return draft && !draft.block ? { show: draft.show, minutes: minutes(), mustSee: draft.mustSee } : null;
    },
    get editing() {
      return draft?.block?.id ?? null;
    },
  };
}

function tell(block) {
  const [words, kind] = lockWords(block);
  if (!block.episodes.length && block.lock !== 'nothing') return [];
  return [
    make(
      'details',
      {},
      make('summary', { className: kind }, words),
      block.lock === 'nothing' ? make('p', {}, 'Codename: Kaiju found nothing that plays for any episode. It looks again by itself. You can also choose another show.') : '',
      make('ul', {}, ...block.episodes.map((episode) => make('li', {}, episodeMark(episode, true)))),
    ),
  ];
}
