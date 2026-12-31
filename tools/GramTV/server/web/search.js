// The search by name: what was found comes while somebody types, as posters.
import { get, make, messageLine } from './page.js';
import { posterCards } from './poster.js';
import { starButton } from './plan.js';
import { ringButton } from './safety-net.js';

/** How long typing must rest before a search goes out. */
const REST_MS = 100;

/**
 * Searches for what is typed in `box` and shows it in `place`, and gives the show that was chosen to `pick`. Enter takes
 * the first one, and the arrow keys walk the box and the posters in `around`. `changed` runs when the words do.
 */
export function posterSearch({ box, place, around, pick, changed }) {
  const line = messageLine();
  const cards = make('div', {});
  place.append(line, cards);
  let timer;
  let asked = '';
  /** What was found for `asked`, once it came. */
  let found = null;
  let isEntered = false;

  box.addEventListener('input', () => {
    isEntered = false;
    look(REST_MS);
    changed();
  });
  around.addEventListener('keydown', walk);

  function look(rest) {
    clearTimeout(timer);
    const words = box.value.trim();
    if (words === asked && found) return;
    asked = words;
    found = null;
    if (words) timer = setTimeout(() => ask(words), rest);
    else show([], '');
  }

  async function ask(words) {
    let shows = [];
    let text = '';
    let kind = 'quiet';
    try {
      ({ shows } = await get(`/api/shows?search=${encodeURIComponent(words)}`));
      if (!shows.length) text = `Nothing found for “${words}”.`;
    } catch (error) {
      [text, kind] = [error.message, 'bad'];
    }
    // Something else was typed meanwhile. What was found before stays until the answer to that is there.
    if (words !== asked) return;
    // After a problem the same words are asked again.
    found = kind === 'bad' ? null : shows;
    show(shows, text, kind);
    if (isEntered && shows.length) pick(shows[0]);
    isEntered = false;
  }

  function show(shows, text, kind) {
    line.say(text, kind);
    line.hidden = !text;
    cards.replaceChildren(posterCards(shows, pick, (show) => [starButton(show), ringButton(show)]));
    changed();
  }

  function walk(event) {
    const all = [...around.querySelectorAll('.card')].filter((card) => card.offsetParent);
    const at = all.indexOf(document.activeElement);
    const inBox = document.activeElement === box;
    if (event.key === 'Enter' && inBox) {
      event.preventDefault();
      if (!box.value.trim()) return;
      if (found?.length) return pick(found[0]);
      isEntered = true;
      return look(0);
    }
    if ((at < 0 && !inBox) || (inBox && event.key !== 'ArrowDown') || !all.length) return;
    const columns = all.filter((card) => card.getBoundingClientRect().top === all[0].getBoundingClientRect().top).length;
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: inBox ? 1 : columns }[event.key];
    if (!step) return;
    event.preventDefault();
    if (at + step < 0) box.focus();
    else all[at + step]?.focus();
  }

  // Somebody can have typed before this was there.
  look(0);

  return {
    clear() {
      box.value = '';
      isEntered = false;
      look(0);
      changed();
    },
  };
}
