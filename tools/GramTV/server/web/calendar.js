// The calendar: the week, a day or a month, and what is done with them.
import { timesOf, withSeason } from './block-words.js';
import { intoFreeTime, proposeWeek, swapShow } from './build-week.js';
import { weekBuilder } from './builder.js';
import { makeChooser } from './chooser.js';
import { copyDay, copyWeek } from './copy.js';
import { addDays, addMonths, datesFrom, daysBetween, firstOfMonth, minutesOf, mondayOf, monthName, spanOf, timeAt, weekday, weekName } from './dates.js';
import { dayGrid } from './day-grid.js';
import { carry, drag, placeAt, snapped } from './drag.js';
import { closed, hasJustClosed, opened } from './layers.js';
import { lockInBar } from './lockin.js';
import { monthTable, weeksOf } from './month.js';
import { choices, dayName, get, icon, make, messageLine, onTheClock, post } from './page.js';
import { makePanel } from './panel.js';
import { loadPlan, planNow, starButton } from './plan.js';
import { posterCards } from './poster.js';
import { loadNet, netRow, onNet, ringButton, turn } from './safety-net.js';
import { say } from './said.js';
import { makeShowPage } from './show.js';
import { inTheWay, spanOn, usualLength } from './times.js';

/** By the name in the address, as `#week/2026-03-02`. `dates` are the first and the last that a view needs. */
const VIEWS = {
  week: {
    name: 'Week',
    title: (date) => weekName(mondayOf(date)),
    dates: (date) => [mondayOf(date), addDays(mondayOf(date), 7)],
    move: (date, by) => addDays(date, by * 7),
  },
  // One day comes with its week, so that the panel knows what is on.
  day: { name: 'Day', title: dayName, dates: (date) => [mondayOf(date), addDays(mondayOf(date), 7)], move: addDays },
  month: {
    name: 'Month',
    title: monthName,
    dates: (date) => [weeksOf(date)[0], addDays(weeksOf(date).at(-1), 6)],
    move: addMonths,
  },
};
const DAY = 24 * 60;
const LOOK_AGAIN_MS = 20_000;
const LOCKING_IN_MS = 3_000;

const $ = (id) => document.getElementById(id);

let view = 'week';
/** A date within what is shown. Empty until the server said what today is. */
let date = '';
/** The last answer of the server. */
let last = null;
let timer;
/** The proposal of "Build my week": `{ blocks, isMixed, isInstead }`, null while there is none. */
let proposal = null;
/** What the mouse drags: `{ show, spans, isTaken, lifted }`, null while it does not. */
let dragged = null;
/** The blocks that were selected with Shift, by their ids. */
let selected = [];

const line = messageLine();
const title = make('h2', {});
const shown = make('div', { id: 'schedule' });
const views = choices('View', Object.entries(VIEWS).map(([key, { name }]) => [key, name]), (key) => go(key, dayToKeep()));
const move = (by, name) => make('button', { type: 'button', className: 'round-button', id: name, onclick: () => go(view, VIEWS[view].move(date, by)) }, icon(name));
const [before, after] = [move(-1, 'before'), move(1, 'after')];
const now = make('button', { type: 'button', className: 'second-button', onclick: () => go(view, last.today) }, 'Today');
const copy = make('button', { type: 'button', className: 'second-button', title: 'Puts the same shows on other weeks', onclick: () => act.copyWeek(mondayOf(date)) }, 'Copy week…');
const REPEATS = 'The weeks to come get the same shows, four weeks ahead, and are locked in by themselves';
const repeats = make('input', { type: 'checkbox', role: 'switch', name: 'repeat', onchange: () => setRepeat(repeats.checked) });
const repeatsLabel = make('label', { className: 'tick', title: REPEATS }, repeats, 'Repeat every week');
const lockIn = lockInBar(refresh, () => lockDates());
// It comes with the first answer of the server, as before that its buttons know no week.
const toolbar = make('div', { className: 'toolbar', hidden: true }, make('div', { className: 'move' }, before, after), title, now, views, make('span', { className: 'spacer' }), repeatsLabel, copy, lockIn);

const build = make('button', { type: 'button', id: 'build', className: 'main-button', onclick: () => builder.open() }, 'Build my week');
$('search').after(build);

const shelf = make('div', { id: 'shelf' });
const panelPlace = make('section', { id: 'panel', hidden: true });
const known = make('div', {});
shelf.append(known, netRow(() => chooser.ask({ title: 'Pick a show for the safety net', pick: (show) => (chooser.shut(), turn(show, true)) })));
$('side').append(shelf, panelPlace);
const needs = make('p', { id: 'needs', className: 'bad', hidden: true });
$('calendar').append(needs, toolbar, line, shown);

const chooser = makeChooser({ box: $('search'), place: $('found'), shows: () => last?.shows ?? [], pick });
const builder = weekBuilder(chooser, propose);
const showPage = makeShowPage($('show'), { changed: refresh, takeBack });
const panel = makePanel(panelPlace, () => ({ ...last, monday: mondayOf(date), day: view === 'day' ? date : null }), {
  change,
  preview: draw,
  openShow: (show, block) => showPage.open(show, block),
  async clearPick(block) {
    try {
      const { undo } = await post('/api/blocks/pick', { id: block.id, season: null, episode: null });
      say(`${weekday(block.date)}, ${timesOf(block)} is back to normal order.`, () => takeBack(undo));
    } catch (error) {
      say(error.message, null, 'bad');
    }
    await refresh();
  },
  another: (block) =>
    chooser.ask({
      title: `What is on instead of ${block.show}?`,
      pick(show) {
        chooser.shut();
        change([{ ...sent(block), showId: show.id }], [], `${show.name} is on instead of ${block.show}.`);
      },
    }),
  async removeShow({ id, name }, to) {
    try {
      const { undo } = await post('/api/schedule/remove-show', { showId: id, from: to ? mondayOf(date) : last.today, to });
      const isAsked = to !== null && last.repeat && mondayOf(date) <= last.repeat.until;
      say(to ? `${name} is off this week.` : `${name} is off for good.`, () => takeBack(undo), '', isAsked ? fromNowOn(undo) : null);
    } catch (error) {
      say(error.message, null, 'bad');
    }
    await refresh();
  },
  shut() {
    putAway();
    shelf.hidden = false;
    draw();
  },
});

const act = {
  place(date, start) {
    if (hasJustClosed()) return;
    const { picked } = panel;
    if (picked) return put(picked.show, date, start, picked.minutes, picked.mustSee);
    chooser.ask({
      title: `What is on ${weekday(date)} at ${onTheClock(timeAt(start))}?`,
      pick(show) {
        chooser.shut();
        putUsual(show, date, start);
      },
    });
  },
  open(block, { shiftKey } = {}) {
    if (shiftKey) return select(block);
    shelf.hidden = true;
    panel.edit(block);
  },
  takeOff: (block) => takeOff([block]),
  swap(block) {
    if (block.mustSee) return say(`${block.show} is must-watch, so it stays at its time.`);
    proposal.blocks = swapShow(proposal.blocks, block, planNow().shows, proposal.isMixed);
    draw();
  },
  /** With a show picked, a drag puts it wherever the mouse comes by, block after block. */
  paint(down) {
    const { picked } = panel;
    if (!picked) return;
    const blocks = [];
    const reach = ({ clientX, clientY }) => {
      const block = freeAt(placeAt(clientX, clientY), picked, blocks);
      if (block) blocks.push(block);
    };
    drag(down, {
      move(event) {
        if (!blocks.length) reach(down);
        reach(event);
        lift({ show: picked.show, spans: blocks.map((own) => ({ date: own.date, ...spanOf(own) })), isTaken: false });
      },
      drop() {
        lift(null);
        if (blocks.length) change(blocks, [], `Added: ${picked.show.name}, ${blocks.length === 1 ? 'once' : `${blocks.length} times`}.`);
      },
      leave: () => lift(null),
    });
  },
  /** A block goes to another time or day. */
  move(down, block) {
    const own = spanOf(block);
    const long = own.to - own.from;
    const held = placeAt(down.clientX, down.clientY).minutes - own.from;
    const others = last.blocks.filter(({ id }) => id !== block.id);
    drag(down, {
      move(event) {
        const place = placeAt(event.clientX, event.clientY);
        if (!place) return lift({ lifted: block.id, show: showOf(block), spans: [], isTaken: false });
        // It holds on to the end of the one before it, and to the beginning of the one after it.
        const edges = others.filter(({ date }) => date === place.date).map(spanOf).flatMap(({ from, to }) => [to, from - long]);
        const from = Math.max(0, Math.min(DAY - 30, snapped(place.minutes - held, edges)));
        lift({ lifted: block.id, show: showOf(block), spans: [{ date: place.date, from, to: from + long }], isTaken: inTheWay(others, [place.date], from, long).length > 0 });
      },
      drop: () => letGo(block, 'Moved'),
      leave: () => lift(null),
    });
  },
  /** Its lower edge is pulled, as far as the next block. */
  stretch(down, block) {
    const { from } = spanOf(block);
    const others = last.blocks.filter(({ id }) => id !== block.id);
    const next = Math.min(from + DAY, ...inTheWay(others, [block.date], from, DAY).map((other) => spanOn(other, block.date).from));
    drag(down, {
      move(event) {
        // Only up and down count.
        const place = placeAt(down.clientX, event.clientY);
        if (!place) return;
        const to = Math.min(next, Math.max(from + 30, snapped(place.minutes, [next])));
        lift({ lifted: block.id, show: showOf(block), spans: [{ date: block.date, from, to }], isTaken: false });
      },
      drop: () => letGo(block, 'Saved'),
      leave: () => lift(null),
    });
  },
  copyDay: (date) => copyDay(date, last.today, copied),
  copyWeek: (monday) => copyWeek(monday, last.today, copied),
  showDay: (date) => go('day', date),
  showWeek: (monday) => go('week', monday),
  lockIn: (from, to) => lockIn.start(from, to),
};

addEventListener('hashchange', () => readAddress() && refresh());
addEventListener('visibilitychange', () => document.hidden || refresh());
readAddress();
refresh();
loadPlan().catch(({ message }) => say(message, null, 'bad'));
look();
// A show of the net is one of the shelf.
onNet(() => last && refresh());
setInterval(() => document.hidden || look(), LOOK_AGAIN_MS);

/** The safety net, and whether the TV can get its videos at all. */
async function look() {
  try {
    const { hub } = await loadNet();
    needs.hidden = hub !== null && hub.problem !== 'refused';
    needs.replaceChildren(
      hub ? 'Codename: Kaiju does not know the install link any more, so nothing can play. ' : 'Nothing can play yet: the install link of Codename: Kaiju is missing. ',
      make('a', { href: '/settings.html' }, 'Put it in the settings'),
    );
  } catch {
    // The week says it.
  }
}

function readAddress() {
  const [, key, day] = /^#(week|day|month)\/(2\d{3}-\d\d-\d\d)$/.exec(location.hash) ?? [];
  if (!key || Number.isNaN(Date.parse(day))) return false;
  [view, date] = [key, day];
  return true;
}

/** The address changes, and with it what is shown, so that the browser's own Back works. */
function go(to, day) {
  const address = `#${to}/${to === 'month' ? firstOfMonth(day) : to === 'week' ? mondayOf(day) : day}`;
  if (address === location.hash) refresh();
  else location.hash = address;
}

/** Where another view begins: today when it is shown now, else the first day. */
function dayToKeep() {
  if (view === 'day') return date;
  const [from, to] = VIEWS[view].dates(date);
  return from <= last.today && last.today <= to ? last.today : date;
}

function lockDates() {
  if (view === 'day') return [date, date];
  if (view === 'week') return [mondayOf(date), addDays(mondayOf(date), 6)];
  return [firstOfMonth(date), addDays(addMonths(date, 1), -1)];
}

/** What the server takes of a block. */
const sent = ({ id, showId, date, start, end, mustSee }) => ({ id, showId, date, start, end, mustSee });

/** Changes the schedule and says so, with the way back. Gives whether it went well. */
async function change(put, remove, text) {
  try {
    const { undo } = await post('/api/schedule', { put, remove });
    if (last.repeat && mondayOf(date) <= last.repeat.until) say(`${text} Only this week.`, () => takeBack(undo), '', fromNowOn(undo));
    else say(text, () => takeBack(undo));
    return true;
  } catch (error) {
    say(error.message, null, 'bad');
    return false;
  } finally {
    await refresh();
  }
}

/** While the week repeats, a change can also count for the weeks after it. */
const fromNowOn = (undo) => ({
  text: 'From now on',
  title: 'The weeks after this one change too',
  async run() {
    try {
      const all = await post('/api/repeat/onward', { undo });
      say('It is so from now on, every week.', () => takeBack(all.undo));
    } catch (error) {
      say(error.message, null, 'bad');
    }
    await refresh();
  },
});

async function setRepeat(on) {
  try {
    const { undo } = await post('/api/repeat', on ? { on, from: date } : { on });
    say(on ? 'This week repeats now, every week.' : 'The weeks do not repeat any more. What is on stays.', () => takeBack(undo));
  } catch (error) {
    say(error.message, null, 'bad');
  }
  await refresh();
}

async function takeBack(undo) {
  await post('/api/undo', { undo });
  await refresh();
}

async function copied(text, undo) {
  say(text, () => takeBack(undo));
  await refresh();
}

/** Puts one episode of a show at a free time. */
async function putUsual(show, date, start) {
  try {
    await put(show, date, start, usualLength(await get(`/api/show?id=${encodeURIComponent(show.id)}`)));
  } catch (error) {
    say(error.message, null, 'bad');
  }
}

/** Puts a show at a free time, for as long as there is room. */
function put(show, date, start, minutes, mustSee = false) {
  const next = last.blocks.filter((block) => block.date === date).map((block) => spanOf(block).from).filter((from) => from > start);
  const block = { showId: show.id, date, start: timeAt(start), end: timeAt(Math.min(start + minutes, ...next)), mustSee };
  return change([block], [], `Added: ${show.name}, ${weekday(date)}, ${timesOf(block)}.`);
}

/** The block that a drag puts at a place, null where nothing is free. `more` are those it has put already. */
function freeAt(place, { show, minutes, mustSee }, more = []) {
  if (!place) return null;
  const { date } = place;
  const busy = [...last.blocks, ...more];
  if (inTheWay(busy, [date], Math.floor(place.minutes), 1).length) return null;
  // Within the half hour it begins where the one before it ends.
  const slot = Math.floor(place.minutes / 30) * 30;
  const start = Math.max(slot, ...inTheWay(busy, [date], slot, Math.floor(place.minutes) - slot + 1).map((block) => spanOn(block, date).to));
  const next = Math.min(start + minutes, ...inTheWay(busy, [date], start, minutes).map((block) => spanOn(block, date).from));
  const isGone = date < last.today || (date === last.today && next <= minutesOf(last.time));
  return start >= DAY || isGone ? null : { showId: show.id, date, start: timeAt(start), end: timeAt(next), mustSee };
}

// A poster goes with the pointer: the one that is dragged, and over the week that of the show that is picked.
let held = null;
const putAway = carry(({ target }) => held ?? (target.closest?.('#schedule .line') ? (panel.picked?.show ?? null) : null));

/** A poster is dragged from the search or from the shelf to a time of the week. */
addEventListener('pointerdown', (down) => {
  const card = down.target.closest?.('.card');
  if (!card || chooser.isAsked || proposal || view === 'month') return;
  const show = { id: card.dataset.id, name: card.title, year: card.dataset.year };
  let minutes = 30;
  let block = null;
  const done = () => {
    held = null;
    putAway();
    $('found').classList.toggle('aside', false);
    lift(null);
  };
  drag(down, {
    move(event) {
      if (!held) {
        held = show;
        // The sheet makes way for the week.
        $('found').classList.add('aside');
        get(`/api/show?id=${encodeURIComponent(show.id)}`).then((info) => (minutes = usualLength(info)), () => {});
      }
      block = freeAt(placeAt(event.clientX, event.clientY), { show, minutes, mustSee: false });
      lift({ show, spans: block ? [{ date: block.date, ...spanOf(block) }] : [], isTaken: false });
    },
    drop() {
      done();
      if (!block) return;
      chooser.shut();
      change([block], [], `Added: ${show.name}, ${weekday(block.date)}, ${timesOf(block)}.`);
    },
    leave: done,
  });
});

// Selecting blocks: a click selects one, which opens its panel, and Shift adds more. Delete takes them off.
const selectedText = make('b', {});
const selection = make(
  'div',
  { id: 'selection', hidden: true },
  selectedText,
  make('button', { type: 'button', className: 'main-button', onclick: () => takeOff(blocksOf(selected)) }, 'Take them off'),
  make('button', { type: 'button', className: 'round-button', ariaLabel: 'Close', title: 'Close', onclick: () => clearSelection() }, icon('close')),
);
document.body.append(selection);

const blocksOf = (ids) => last.blocks.filter(({ id }) => ids.includes(id));

function select({ id }) {
  const all = [...new Set([...selected, panel.editing].filter(Boolean))];
  const now = all.includes(id) ? all.filter((other) => other !== id) : [...all, id];
  panel.shut();
  if (!now.length) return clearSelection();
  selected = now;
  opened(selection, clearSelection, (target, { shiftKey }) => shiftKey && target.closest('.block'));
  draw();
}

function clearSelection() {
  selected = [];
  closed(selection);
  draw();
}

function takeOff(blocks) {
  if (!blocks.length) return;
  const [{ show, date, start }] = blocks;
  if (selected.length) clearSelection();
  if (panel.editing) panel.shut();
  return change([], blocks.map(({ id }) => id), blocks.length === 1 ? `Taken off: ${show}, ${weekday(date)}, ${onTheClock(start)}.` : `Taken off: ${blocks.length} blocks.`);
}

addEventListener('keydown', (event) => {
  if (event.key !== 'Delete' && event.key !== 'Backspace') return;
  // In a field it is about what is typed. The search box has nothing to lose while it is empty.
  const isTyping = event.target.matches?.('input, select') && !(event.target === $('search') && !event.target.value);
  if (isTyping || document.querySelector('dialog[open]') || !$('found').hidden || !$('show').hidden) return;
  const focused = /^block-(.+)$/.exec(document.activeElement?.id ?? '')?.[1];
  const ids = selected.length ? selected : [panel.editing ?? focused];
  const blocks = last ? blocksOf(ids) : [];
  if (!blocks.length) return;
  event.preventDefault();
  takeOff(blocks);
});

const showOf = ({ showId, show, year }) => ({ id: showId, name: show, year });

function lift(what) {
  dragged = what;
  // Let go or given up: the week shows at once how it is.
  if (!what) isPressed = false;
  draw();
}

/** The mouse let go of a block: where it is now, it is on. */
function letGo(block, word) {
  const { spans, isTaken } = dragged;
  lift(null);
  if (isTaken) return say('Another show is on there already.', null, 'bad');
  for (const { date, from, to } of spans) {
    const now = { ...sent(block), date, start: timeAt(from), end: timeAt(to) };
    if (date === block.date && now.start === block.start && now.end === block.end) return;
    change([now], [], `${word}: ${block.show}, ${weekday(date)}, ${timesOf(now)}.`);
  }
}

/** A show that was just found, or one of the shelf. */
function pick(show) {
  chooser.shut();
  if (view === 'month') go('week', dayToKeep());
  shelf.hidden = true;
  panel.pick(show);
}

/** The second step of "Build my week": the whole week stands there as a proposal. */
async function propose({ isMixed = false, isInstead = proposal?.isInstead ?? false } = {}) {
  chooser.shut();
  if (view !== 'week') go('week', dayToKeep());
  const plan = planNow();
  const notFirst = proposal?.blocks.find(({ mustSee }) => !mustSee)?.showId;
  proposal = { blocks: proposeWeek({ ...plan, dates: datesFrom(mondayOf(date), 7), isMixed, notFirst }), isMixed, isInstead };
  opened(proposalBar, leaveProposal, () => true);
  draw();
}

/** Those that "Replace this week" would take off: what has not begun yet. */
const replaceable = () => {
  const sunday = addDays(mondayOf(date), 6);
  return last.blocks.filter(({ date: day, start }) => day <= sunday && (day > last.today || (day === last.today && start > last.time)) && day >= mondayOf(date));
};
const kept = () => (proposal.isInstead ? last.blocks.filter((block) => !replaceable().includes(block)) : last.blocks);
const proposed = () => intoFreeTime(proposal.blocks, kept(), last);

const instead = make('input', { type: 'checkbox', onchange: () => ((proposal.isInstead = instead.checked), draw()) });
const insteadLabel = make('label', { className: 'tick' }, instead, 'Replace what is on this week');
const repeatNew = make('input', { type: 'checkbox', role: 'switch', name: 'repeatNew', checked: true });
const repeatNewText = make('span', {});
const mix = make('button', { type: 'button', className: 'link', title: 'Every day gets shows of its own', onclick: () => propose({ isMixed: !proposal.isMixed }) });
const confirm = make('button', { type: 'button', className: 'main-button', onclick: accept }, 'Put it on the schedule');
const proposalBar = make(
  'div',
  { className: 'toolbar proposal', hidden: true },
  make('div', {}, make('h2', {}, 'How about this week?'), make('p', { className: 'quiet' }, 'Click a show to swap it.')),
  mix,
  make('span', { className: 'spacer' }),
  insteadLabel,
  make('label', { className: 'tick', title: REPEATS }, repeatNew, repeatNewText),
  make('button', { type: 'button', className: 'second-button', onclick: () => (leaveProposal(), builder.open()) }, 'Change the shows'),
  make('button', { type: 'button', className: 'second-button', onclick: () => propose({ isMixed: proposal.isMixed }) }, 'Shuffle'),
  confirm,
  make('button', { type: 'button', className: 'round-button', ariaLabel: 'Close', title: 'Close', onclick: leaveProposal }, icon('close')),
);
toolbar.after(proposalBar);

function leaveProposal() {
  proposal = null;
  closed(proposalBar);
  draw();
}

async function accept() {
  const blocks = proposed().map(sent);
  const remove = proposal.isInstead ? replaceable().map(({ id }) => id) : [];
  const monday = mondayOf(date);
  const isRepeated = repeatNew.checked;
  if (!blocks.length && !isRepeated) return say('Nothing of it is still to come this week. Go to the next one with the arrow.', null, 'bad');
  // What repeats is the whole week, also the days of it that are over already.
  const always = { today: '2000-01-01', time: '00:00' };
  const own = kept().filter(({ date }) => date >= monday && date <= addDays(monday, 6));
  const week = [...own, ...intoFreeTime(proposal.blocks, kept(), always)].map((block) => ({ ...sent(block), id: undefined, day: daysBetween(monday, block.date) }));
  const undoes = [];
  try {
    if (blocks.length || remove.length) undoes.unshift((await post('/api/schedule', { put: blocks, remove })).undo);
    if (isRepeated && !last.repeat) undoes.unshift((await post('/api/repeat', { on: true, from: monday, blocks: week })).undo);
    else if (isRepeated && undoes.length) undoes[0] = (await post('/api/repeat/onward', { undo: undoes[0] })).undo;
    leaveProposal();
    say(`Your week is on the schedule${isRepeated ? ', and repeats every week' : ''}.`, async () => {
      for (const undo of undoes) await takeBack(undo);
    });
  } catch (error) {
    say(error.message, null, 'bad');
  }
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
    const isNewShelf = JSON.stringify(last?.shows) !== JSON.stringify(answer.shows);
    last = answer;
    if (isNewShelf) drawShelf();
    line.say('');
    panel.update();
    showPage.sync(last.blocks);
    draw();
  } catch (error) {
    line.say(error.message, 'bad');
  }
  clearTimeout(timer);
  timer = setTimeout(() => (document.hidden ? null : refresh()), last?.lockIn.running ? LOCKING_IN_MS : LOOK_AGAIN_MS);
}

function drawShelf() {
  known.replaceChildren(
    ...(last.shows.length
      ? [make('h2', {}, 'Your shows'), posterCards(last.shows, pick, (show) => [starButton(show), ringButton(show), removeShelfButton(show)])]
      : [make('h2', {}, 'Your shows'), make('p', { className: 'quiet' }, 'Search for a show above. The ones you use stay here.')]),
  );
}

function removeShelfButton(show) {
  return make(
    'button',
    {
      type: 'button',
      className: 'shelf-remove',
      ariaLabel: `Remove ${show.name} from Your shows`,
      title: `Remove ${show.name} from Your shows`,
      onclick: (event) => {
        event.stopPropagation();
        removeFromShelf(show);
      },
    },
    icon('close'),
  );
}

async function removeFromShelf(show) {
  try {
    const { removedBlocks, undo } = await post('/api/shows/remove', { showId: show.id });
    if (panel.picked?.show.id === show.id || last.blocks.find((b) => b.id === panel.editing)?.showId === show.id) panel.shut();
    if (showPage.showing === show.id) showPage.shut();
    const extra = removedBlocks ? ` (${removedBlocks === 1 ? '1 block' : `${removedBlocks} blocks`} taken off)` : '';
    say(`Removed ${show.name} from Your shows${extra}.`, async () => {
      await takeBack(undo);
      await loadNet();
      await loadPlan();
    });
    await loadNet();
    await loadPlan();
  } catch (error) {
    say(error.message, null, 'bad');
  }
  await refresh();
}

let drawn = '';
/** While the mouse is down the week is not drawn anew: what it clicks would be gone before it is let go. */
let isPressed = false;
addEventListener('pointerdown', () => (isPressed = true), true);
for (const end of ['pointerup', 'pointercancel']) {
  addEventListener(end, () => {
    isPressed = false;
    // The click itself comes first.
    setTimeout(draw);
  }, true);
}

function draw() {
  if (!last) return;
  toolbar.hidden = proposal !== null;
  proposalBar.hidden = proposal === null;
  if (proposal) {
    mix.textContent = proposal.isMixed ? 'Same every day' : 'Mix it up';
    insteadLabel.hidden = !replaceable().length;
    instead.checked = proposal.isInstead;
    repeatNewText.textContent = last.repeat ? 'From now on, every week' : 'Repeat every week';
  }
  selection.hidden = !selected.length;
  selectedText.textContent = selected.length === 1 ? '1 block selected' : `${selected.length} blocks selected`;
  lockIn.update(last, view);
  title.textContent = VIEWS[view].title(date);
  views.press((key) => key === view);
  const { name } = VIEWS[view];
  before.ariaLabel = before.title = `${name} before`;
  after.ariaLabel = after.title = `Next ${name.toLowerCase()}`;
  now.hidden = view === 'week' ? mondayOf(date) === mondayOf(last.today) : view === 'day' ? date === last.today : firstOfMonth(date) === firstOfMonth(last.today);
  repeats.checked = last.repeat !== null;
  const hasBlocks = last.blocks.some((block) => block.date >= mondayOf(date) && block.date <= addDays(mondayOf(date), 6));
  repeatsLabel.hidden = view !== 'week' || (!last.repeat && !hasBlocks);
  // The weeks copy themselves then.
  copy.hidden = last.repeat !== null || view !== 'week' || !last.blocks.some((block) => block.date >= mondayOf(date));

  const grid = {
    blocks: proposal ? kept() : withSeason(last.blocks, last.lockIn),
    proposed: proposal ? proposed() : [],
    preview: dragged ?? panel.preview,
    lifted: dragged?.lifted ?? null,
    selected,
    editing: panel.editing,
    today: last.today,
    time: last.time,
  };
  const text = JSON.stringify([view, date, grid]);
  if (text === drawn || (isPressed && !dragged)) return;
  drawn = text;
  const focused = document.activeElement?.id;
  if (view === 'month') shown.replaceChildren(monthTable({ ...last, date }, act));
  else shown.replaceChildren(dayGrid({ ...grid, dates: view === 'day' ? [date] : datesFrom(mondayOf(date), 7) }, act, view === 'day'));
  if (view === 'week' && !grid.proposed.length && !grid.preview && !last.blocks.some((block) => block.date >= mondayOf(date))) shown.append(nothingYet());
  // What had the focus was drawn anew.
  if (focused && document.activeElement === document.body) $(focused)?.focus();
}

function nothingYet() {
  return make(
    'div',
    { className: 'nothing-yet' },
    make('h2', {}, 'Nothing is on this week yet'),
    make('button', { type: 'button', className: 'main-button', onclick: () => builder.open() }, 'Build my week'),
    make('p', { className: 'quiet' }, 'Pick the shows, and the whole week is filled in for you. Or click any time to put a show there.'),
  );
}
