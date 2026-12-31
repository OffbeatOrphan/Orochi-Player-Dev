// The form for one block, new or on the schedule already.
import { episodeMark, lockWords, looksAgain } from './block-words.js';
import { dayName, get, make, messageLine, onTheClock, post, run, showName } from './page.js';
import { showPicker } from './show-picker.js';

const CHECKS = {
  available: ['Codename: Kaiju came up with a video for it.', 'good'],
  nothing: ['Codename: Kaiju has nothing to play for it.', 'bad'],
  unknown: ['Codename: Kaiju was still looking after a minute, so nobody knows yet. Try again later.', 'quiet'],
  away: ['Codename: Kaiju did not answer. Try again in a minute.', 'bad'],
  refused: ['Codename: Kaiju does not know the install link any more.', 'bad'],
  'no-link': ['There is no install link of Codename: Kaiju yet.', 'bad'],
  busy: ['An episode for the TV is being prepared. Try again in a minute.', 'quiet'],
};

/**
 * Opens the form. `block` holds what is filled in: `date`, `start` and `end`, and all the rest of one that is on the
 * schedule. `shows` are the shows of this home. `done` gets a line that tells what was done.
 */
export function openBlockForm(block, shows, done) {
  const isNew = !block.id;
  const line = messageLine();
  const about = messageLine();

  const show = make('select', { name: 'showId', required: true, onchange: () => tell() });
  const offer = ({ id, name, year }) => make('option', { value: id }, showName({ name, year }));
  show.append(...shows.map(offer));
  if (block.showId) show.value = block.showId;

  const other = make('details', { open: !shows.length }, make('summary', {}, 'Another show'));
  other.append(
    showPicker((found) => {
      if (![...show.options].some(({ value }) => value === found.id)) show.prepend(offer(found));
      show.value = found.id;
      other.open = false;
      show.focus();
      tell();
    }),
  );

  const date = make('input', { type: 'date', name: 'date', required: true, value: block.date });
  const start = make('input', { type: 'time', name: 'start', required: true, value: block.start });
  const end = make('input', { type: 'time', name: 'end', required: true, value: block.end });
  const mustSee = make('input', { type: 'checkbox', name: 'mustSee', checked: block.mustSee ?? false });

  const check = make('button', { type: 'button', onclick: checkNext }, 'Check its next episode');
  const remove = make(
    'button',
    {
      type: 'button',
      className: 'danger',
      onclick: () =>
        run(form, line, async () => {
          await post('/api/blocks/remove', { id: block.id });
          finish(`${block.show} is off the schedule on ${dayName(block.date)}.`);
        }),
    },
    'Take it off',
  );

  const form = make(
    'form',
    {
      onsubmit(event) {
        event.preventDefault();
        run(form, line, async () => {
          const { block: saved } = await post('/api/blocks', {
            id: block.id,
            showId: show.value,
            date: date.value,
            start: start.value,
            end: end.value,
            mustSee: mustSee.checked,
          });
          const when = `${dayName(saved.date)}, ${onTheClock(saved.start)} to ${onTheClock(saved.end)}`;
          finish(`${isNew ? 'Added' : 'Saved'}: ${saved.show}, ${when}.`);
        });
      },
    },
    make('label', { className: 'whole' }, 'Show', show),
    make('label', {}, 'Date', date),
    make('label', {}, 'From', start),
    make('label', {}, 'To', end),
    make(
      'label',
      { className: 'tick' },
      mustSee,
      make('span', {}, make('b', {}, 'Must-See'), ': when the TV was off all through it, one episode plays first when the TV is turned on later that day.'),
    ),
    make(
      'div',
      { className: 'buttons' },
      make('button', { className: 'main' }, isNew ? 'Add to the schedule' : 'Save'),
      make('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel'),
      isNew ? check : remove,
    ),
  );

  const heading = make('h2', { id: 'block-form-title' }, isNew ? 'Add a show' : block.show);
  const dialog = make('dialog', { onclose: () => dialog.remove() }, heading, ...(isNew ? [] : [episodesOf(block)]), form, line, about, other);
  dialog.setAttribute('aria-labelledby', heading.id);
  document.body.append(dialog);
  dialog.showModal();
  if (shows.length) show.focus();
  else dialog.querySelector('[name=show]').focus();
  tell();

  function finish(text) {
    dialog.close();
    done(text);
  }

  /** What helps to choose the times. */
  async function tell() {
    const id = show.value;
    check.disabled = !id;
    about.say('');
    if (!id) return null;
    try {
      const found = await get(`/api/show?id=${encodeURIComponent(id)}`);
      if (show.value !== id) return null;
      const count = found.episodes.length;
      about.say(`${count} ${count === 1 ? 'episode' : 'episodes'} of about ${found.minutes} minutes.`);
      return found;
    } catch (error) {
      about.say(error.message, 'bad');
      return null;
    }
  }

  async function checkNext() {
    const found = await tell();
    if (!found) return;
    const { season, episode } = found.next;
    const name = `Season ${season}, episode ${episode}:`;
    line.say(`${name} asking Codename: Kaiju. This can take a minute…`);
    await run(check, line, async () => {
      const { state } = await post('/api/check', { showId: found.id, season, episode });
      const [text, kind] = CHECKS[state];
      line.say(`${name} ${text}`, kind);
    });
  }
}

function episodesOf(block) {
  const [words, kind] = lockWords(block);
  const again = block.looksAgain ? ` It is looked at again by itself ${looksAgain(block.looksAgain)}.` : '';
  return make(
    'div',
    { className: 'its-episodes' },
    make('p', { className: kind }, block.lock === 'nothing' ? `Codename: Kaiju found nothing to play in any season of this show.${again} You can also choose another show.` : words),
    make('ul', {}, ...block.episodes.map((episode) => make('li', {}, episodeMark(episode, true)))),
    block.lock === 'locked' ? make('p', { className: 'quiet' }, 'Saving a change unlocks this block. The others stay locked in.') : '',
  );
}
