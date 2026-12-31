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
