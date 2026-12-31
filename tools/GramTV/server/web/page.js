// What every part of the page uses.

/** Asks the server. What it throws has a message that can be shown as it is. */
export async function get(path) {
  return answerOf(fetch(path));
}

export async function post(path, body) {
  return answerOf(
    fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  );
}

async function answerOf(asked) {
  let answer, body;
  try {
    answer = await asked;
    body = await answer.json();
  } catch {
    throw new Error('GramTV’s server did not answer. Try again in a minute.');
  }
  if (!answer.ok) throw new Error(body.error);
  return body;
}

/** Makes an element: `make('button', { type: 'button', onclick }, 'Add')`. Text always stays text. */
export function make(tag, properties = {}, ...inside) {
  const element = Object.assign(document.createElement(tag), properties);
  element.append(...inside);
  return element;
}

/** A line that tells how something went, also to a screen reader: `line.say('Added.', 'good')`. */
export function messageLine() {
  const line = make('p', { role: 'status' });
  line.say = (text, kind = 'quiet') => {
    line.textContent = text;
    line.className = kind;
  };
  return line;
}

/** Runs what a form or button does, with its buttons off meanwhile, and says it when it goes wrong. */
export async function run(element, line, work) {
  const buttons = element.matches('button') ? [element] : [...element.querySelectorAll('button')];
  buttons.forEach((button) => (button.disabled = true));
  try {
    await work();
  } catch (error) {
    line.say(error.message, 'bad');
  } finally {
    buttons.forEach((button) => (button.disabled = false));
  }
}

/** `9:30 PM` from `21:30`. */
export function onTheClock(time) {
  const hour = Number(time.slice(0, 2));
  return `${hour % 12 || 12}${time.slice(2)} ${hour < 12 ? 'AM' : 'PM'}`;
}

/** `Monday, March 2` from `2026-03-02`. */
export function dayName(date) {
  return new Date(`${date}T12:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
}

/** Many old shows share a name, so the year stands beside it. */
export function showName({ name, year }) {
  return year ? `${name} (${year})` : name;
}

const DRAWN = {
  before: 'M15 5l-7 7 7 7',
  after: 'M9 5l7 7-7 7',
  close: 'M6 6l12 12M18 6L6 18',
  copy: 'M9 9h10v10H9zM15 9V5H5v10h4',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  star: 'M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9-4.3-4.1 5.9-.8z',
  ring: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 8.5a3.5 3.5 0 1 0 0 7a3.5 3.5 0 1 0 0-7M5.6 5.6l3.9 3.9M14.5 14.5l3.9 3.9M18.4 5.6l-3.9 3.9M9.5 14.5l-3.9 3.9',
  clock: 'M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 7.5V12l3.2 2',
  add: 'M12 5v14M5 12h14',
  cross: 'M7 7l10 10M17 7L7 17',
};

/** A small drawing. What it means is said by what holds it. */
export function icon(name) {
  const SVG = 'http://www.w3.org/2000/svg';
  const drawing = document.createElementNS(SVG, 'svg');
  const line = document.createElementNS(SVG, 'path');
  drawing.setAttribute('viewBox', '0 0 24 24');
  drawing.setAttribute('aria-hidden', 'true');
  drawing.setAttribute('class', 'icon');
  line.setAttribute('d', DRAWN[name]);
  drawing.append(line);
  return drawing;
}

/** Buttons of which some are pressed: `choices(name, [[value, text]], onpress)`. `press` says which. */
export function choices(name, all, onpress) {
  const buttons = all.map(([value, text, more]) => make('button', { type: 'button', onclick: () => onpress(value), ...more }, text));
  return Object.assign(make('div', { role: 'group', ariaLabel: name, className: 'choices' }, ...buttons), {
    press: (isPressed) => all.forEach(([value], at) => (buttons[at].ariaPressed = String(isPressed(value)))),
    buttons,
  });
}
