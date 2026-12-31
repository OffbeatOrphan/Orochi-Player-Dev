// Search a show by name and choose one.
import { get, make, messageLine, run, showName } from './page.js';

/** An element to put on the page. `choose` gets `{ id, name, year }`. */
export function showPicker(choose) {
  const words = make('input', { type: 'search', name: 'show', required: true, maxLength: 100, autocomplete: 'off' });
  const line = messageLine();
  const found = make('ul', { className: 'found' });
  const form = make(
    'form',
    {
      onsubmit(event) {
        event.preventDefault();
        found.replaceChildren();
        line.say('Searching…');
        run(form, line, async () => {
          const { shows } = await get(`/api/shows?search=${encodeURIComponent(words.value)}`);
          line.say(shows.length ? 'Choose one:' : 'No show was found under that name.');
          found.replaceChildren(...shows.map(choice));
        });
      },
    },
    make('label', { className: 'wide' }, 'Name of the show', words),
    make('button', {}, 'Search'),
  );

  const choice = (show) =>
    make(
      'li',
      {},
      make(
        'button',
        {
          type: 'button',
          onclick() {
            found.replaceChildren();
            line.say('');
            choose(show);
          },
        },
        showName(show),
      ),
    );

  return make('div', { className: 'show-picker' }, form, line, found);
}
