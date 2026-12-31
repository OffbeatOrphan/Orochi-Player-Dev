// The safety net: the shows that play when nothing is scheduled, and when another show will not play.
import { get, icon, make, post } from './page.js';
import { poster } from './poster.js';
import { say } from './said.js';

const WORDS = 'Safety net: plays when nothing is scheduled, and when another show will not play';

let net = [];
const listeners = [];

/** `tell` runs now and with every change. */
export function onNet(tell) {
  listeners.push(tell);
  tell(net);
}

function setNet({ safetyNet }) {
  if (JSON.stringify(net) === JSON.stringify(safetyNet)) return;
  net = safetyNet;
  drawRings();
  listeners.forEach((tell) => tell(net));
}

/** Gives all the settings: the net comes with them. */
export async function loadNet() {
  const settings = await get('/api/settings');
  setNet(settings);
  return settings;
}

const isIn = (id) => net.some((show) => show.id === id);

/** The life ring of a show. `text` stands beside it where there is room. */
export function ringButton(show, text = '') {
  const button = make(
    'button',
    {
      type: 'button',
      className: 'mark ring',
      title: WORDS,
      ariaLabel: `${show.name}: ${WORDS}`,
      ariaPressed: String(isIn(show.id)),
      onclick: () => turn(show, !isIn(show.id)),
    },
    icon('ring'),
    text,
  );
  button.dataset.id = show.id;
  return button;
}

/** After posters were drawn the rings already say what is so; after a change all of them are told. */
function drawRings() {
  for (const ring of document.querySelectorAll('.ring[data-id]')) ring.ariaPressed = String(isIn(ring.dataset.id));
}

export async function turn(show, on) {
  try {
    setNet(await post('/api/safety-net', { showId: show.id, on }));
    say(on ? `${show.name} is in the safety net.` : `${show.name} is out of the safety net.`, async () =>
      setNet(await post('/api/safety-net', { showId: show.id, on: !on })),
    );
  } catch (error) {
    say(error.message, null, 'bad');
  }
}

/** The net as a small row of posters. `add` lets the owner search for one more. */
export function netRow(add) {
  const row = make('ul', { className: 'small-posters' });
  const hint = make('p', { className: 'quiet' });
  onNet((net) => {
    const plus = make('button', { type: 'button', className: 'add-poster', ariaLabel: 'Add a show to the safety net', title: 'Add a show', onclick: add }, icon('add'));
    row.replaceChildren(
      ...net.map((show) =>
        make(
          'li',
          {},
          make('button', { type: 'button', className: 'small-poster', title: `${show.name}: take it out`, ariaLabel: `Take ${show.name} out of the safety net`, onclick: () => turn(show, false) }, poster(show)),
        ),
      ),
      make('li', {}, plus),
    );
    hint.textContent = {
      0: 'Pick a show that plays when nothing is scheduled, and when another one will not play.',
      1: 'More are better: they take turns, and if one does not play, the next one steps in.',
    }[net.length] ?? 'They take turns when nothing is scheduled, and when another show will not play.';
  });
  return make('section', { className: 'net', ariaLabel: 'Safety net' }, make('h2', {}, icon('ring'), 'Safety net'), row, hint);
}
