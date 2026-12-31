// Choosing a show: what is found covers the week while somebody searches, and also whenever a show is wanted.
import { icon, make } from './page.js';
import { closed, opened } from './layers.js';
import { posterCards } from './poster.js';
import { starButton } from './plan.js';
import { ringButton } from './safety-net.js';
import { posterSearch } from './search.js';

/** `shows` gives the shows of this home. `pick` gets a show when none was asked for, so just from searching. */
export function makeChooser({ box, place, shows, pick }) {
  /** What is asked for: `{ title, pick, isPicked, parts, foot }`, null while somebody just searches. */
  let asked = null;

  const title = make('h2', {});
  const hint = make('p', { className: 'quiet' });
  const close = make('button', { type: 'button', className: 'round-button close', ariaLabel: 'Close', title: 'Close', onclick: () => shut() }, icon('close'));
  const parts = make('div', {});
  const results = make('div', {});
  const own = make('div', {});
  const foot = make('div', { className: 'sheet-foot' });
  const sheet = make('div', { className: 'sheet' }, close, title, parts, hint, results, own, foot);
  place.append(sheet);

  const search = posterSearch({
    box,
    place: results,
    around: document.body,
    pick: (show) => (asked ? asked.pick(show) : pick(show)),
    changed: () => draw(),
  });

  function draw() {
    const words = box.value.trim();
    const isOpen = asked !== null || words !== '';
    const wasOpen = !place.hidden;
    place.hidden = !isOpen;
    if (isOpen && !wasOpen) opened(sheet, shut, (target) => target === box);
    if (!isOpen) return closed(sheet);
    title.textContent = asked?.title ?? '';
    title.hidden = !asked;
    results.hidden = !words;
    own.hidden = words !== '';
    hint.hidden = !asked || words !== '';
    hint.textContent = shows().length ? 'Type a name in the box above, or take one of these:' : 'Type the name of a show in the box above.';
    mark();
  }

  function mark() {
    for (const card of sheet.querySelectorAll('.card')) card.ariaPressed = asked?.isPicked ? String(asked.isPicked(card.dataset.id)) : null;
  }

  function ask(question) {
    asked = question;
    parts.replaceChildren(...(question.parts ?? []));
    foot.replaceChildren(...(question.foot ?? []));
    own.replaceChildren(posterCards(shows(), question.pick, (show) => [starButton(show), ringButton(show)]));
    search.clear();
    draw();
    box.focus();
  }

  function shut() {
    asked = null;
    parts.replaceChildren();
    foot.replaceChildren();
    search.clear();
    box.focus({ preventScroll: true });
  }

  return {
    ask,
    shut,
    mark,
    /** Whether a show is wanted for something of its own, so that its posters are not for the week. */
    get isAsked() {
      return asked !== null;
    },
  };
}
