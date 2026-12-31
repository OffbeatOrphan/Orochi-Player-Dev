// One line at the bottom that tells what was just done, with the way back.
import { make } from './page.js';

const STAYS_MS = 12_000;
/** With a question it stays longer. */
const ASKS_MS = 40_000;

const text = make('p', { role: 'status' });
const back = make('button', { type: 'button', className: 'second-button', onclick: undo }, 'Undo');
const more = make('button', { type: 'button', className: 'main-button' });
const place = make('div', { id: 'said', hidden: true }, text, more, back);
document.body.append(place);
let undoes = [];
let timer;

/**
 * `takeBack` is run by Undo. What went wrong has none. `question` is one more button, `{ text, title, run }`: what it does
 * takes the place of what was done, also for Undo.
 */
export function say(words, takeBack = null, kind = '', question = null) {
  text.textContent = words;
  text.className = kind;
  back.hidden = takeBack === null;
  more.hidden = question === null;
  if (question) {
    Object.assign(more, { textContent: question.text, title: question.title });
    more.onclick = () => (undoes.pop(), question.run());
  }
  undoes = takeBack ? [...undoes.slice(-20), takeBack] : undoes;
  place.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => (place.hidden = true), question ? ASKS_MS : STAYS_MS);
}

/** Takes back the last thing that was done, and with Ctrl+Z also those before it. */
async function undo() {
  const last = undoes.pop();
  if (!last) return;
  try {
    await last();
    say('Undone.');
  } catch (error) {
    undoes = [];
    say(error.message, null, 'bad');
  }
}

document.addEventListener('keydown', (event) => {
  if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.key.toLowerCase() !== 'z') return;
  // In a field with words it takes back the typing.
  if (document.activeElement.matches('input') && document.activeElement.value) return;
  event.preventDefault();
  undo();
});
