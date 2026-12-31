// Dragging with the mouse: blocks, their lower edge, and posters. Everything it does can also be done with clicks.
import { make } from './page.js';
import { poster } from './poster.js';

/** A hand that shakes while it clicks does not drag. */
const LEAST_PX = 6;
/** Places are in steps of so many minutes, and hold on to what is nearer than `NEAR`. */
const STEP = 30;
const NEAR = 12;

/**
 * Follows the mouse from where it was pressed. `move` gets each place it comes to, `drop` the last one, and `leave`
 * runs instead of `drop` after Esc. Without a move it is a click, and nothing of these runs.
 */
export function drag(down, { move, drop, leave }) {
  if (down.button !== 0 || down.pointerType === 'touch') return;
  const ending = new AbortController();
  const { signal } = ending;
  let isOn = false;

  function stop() {
    ending.abort();
    document.body.classList.toggle('dragging', false);
  }

  addEventListener(
    'pointermove',
    (event) => {
      if (!isOn && Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) < LEAST_PX) return;
      isOn = true;
      document.body.classList.add('dragging');
      move(event);
    },
    { signal },
  );
  addEventListener(
    'pointerup',
    (event) => {
      stop();
      if (!isOn) return;
      // The click that comes with letting go is none.
      const quiet = new AbortController();
      addEventListener('click', (click) => click.stopPropagation(), { capture: true, once: true, signal: quiet.signal });
      setTimeout(() => quiet.abort());
      drop(event);
    },
    { signal },
  );
  addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      stop();
      if (isOn) leave();
    },
    { signal, capture: true },
  );
}

/** The date and the minutes of a place on the screen, null when it is not in the week. */
export function placeAt(x, y) {
  for (const line of document.querySelectorAll('#schedule .line')) {
    const box = line.getBoundingClientRect();
    if (x < box.left || x >= box.right || y < box.top || y >= box.bottom) continue;
    const { date, from, hours } = line.dataset;
    return { date, minutes: Number(from) + ((y - box.top) / box.height) * Number(hours) * 60 };
  }
  return null;
}

/** The nearest step, or one of `edges` when that is near. */
export function snapped(minutes, edges = []) {
  const far = (edge) => Math.abs(edge - minutes);
  const [near] = edges.filter((edge) => far(edge) <= NEAR).sort((a, b) => far(a) - far(b));
  return near ?? Math.round(minutes / STEP) * STEP;
}

/** The poster that goes with the pointer. `carried` says for each place which show that is, or null. It gives what puts it away. */
export function carry(carried) {
  const hand = make('div', { id: 'carried', hidden: true });
  let id = null;
  document.body.append(hand);
  addEventListener('pointermove', (event) => {
    const show = carried(event);
    hand.hidden = show === null;
    if (!show) return;
    if (show.id !== id) hand.replaceChildren(poster(show));
    id = show.id;
    hand.style.setProperty('transform', `translate(${event.clientX + 14}px, ${event.clientY + 14}px)`);
  });
  return () => (hand.hidden = true);
}
