// One line at the bottom that tells what was just done, with the way back.
import { make } from './page.js';

const STAYS_MS = 12_000;

const text = make('p', { role: 'status' });
const back = make('button', { type: 'button', className: 'second-button', onclick: undo }, 'Undo');
const place = make('div', { id: 'said', hidden: true }, text, back);
document.body.append(place);
let undoes = [];
let timer;

/** `takeBack` is run by Undo. What went wrong has none. */
export function say(words, takeBack = null, kind = '') {
  text.textContent = words;
  text.className = kind;
  back.hidden = takeBack === null;
  undoes = takeBack ? [...undoes.slice(-20), takeBack] : undoes;
  place.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => (place.hidden = true), STAYS_MS);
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
