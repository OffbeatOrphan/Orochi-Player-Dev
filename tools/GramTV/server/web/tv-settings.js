// The two fallback shows, and what the TV's cards say and for how long.
import { get, make, messageLine, post, run, showName } from './page.js';
import { showPicker } from './show-picker.js';

const place = document.querySelector('#tv-settings');

const FALLBACKS = [
  ['overnight', 'Overnight Comfort Fallback Show', 'Plays whenever the TV is on outside scheduled hours.'],
  ['backup', 'Backup Comfort Show', 'Takes the rest of a block when its show fails again and again.'],
];

get('/api/settings').then(
  (settings) => place.append(make('h2', {}, 'Fallback shows'), ...FALLBACKS.map((which) => fallback(which, settings)), cards(settings)),
  (error) => place.append(make('p', { className: 'bad' }, error.message)),
);

function fallback([which, name, about], settings) {
  const chosen = messageLine();
  const line = messageLine();
  const picker = make('div', { hidden: true });
  const change = make('button', { type: 'button', onclick: () => open(picker.hidden) });
  const none = make('button', { type: 'button', onclick: () => choose(none, null) }, 'None');
  const row = make('div', { className: 'fallback', id: which }, make('h3', {}, name), make('p', { className: 'quiet' }, about), chosen);
  row.append(make('div', { className: 'buttons' }, change, none), picker, line);

  function open(isOpen) {
    picker.hidden = !isOpen;
    picker.replaceChildren(...(isOpen ? [showPicker(({ id }) => choose(picker, id))] : []));
    if (isOpen) picker.querySelector('input').focus();
  }
  function choose(element, showId) {
    line.say('Saving…');
    return run(element, line, async () => {
      show(await post('/api/comfort', { which, showId }));
      open(false);
      line.say('Saved.', 'good');
    });
  }
  function show({ comfort }) {
    const now = comfort[which];
    if (now) chosen.say(showName(now), 'chosen');
    else chosen.say('None is chosen, so the TV may have nothing to play.', 'bad');
    change.textContent = now ? 'Change' : 'Choose a show';
    none.hidden = !now;
  }
  show(settings);
  return row;
}

function cards({ cards, limits }) {
  const line = messageLine();
  const text = (name, label) =>
    make('label', { className: 'wide' }, label, make('input', { name, value: cards[name], maxLength: limits.letters, autocomplete: 'off' }));
  const minutes = (name, label) =>
    make(
      'label',
      {},
      `${label}, 0 to ${limits.minutes} minutes`,
      make('input', { type: 'number', name, value: cards[name], min: 0, max: limits.minutes, step: 0.5, required: true }),
    );
  const form = make(
    'form',
    {
      onsubmit(event) {
        event.preventDefault();
        run(form, line, async () => {
          const { morning, afternoon, evening, signature, breakMinutes, welcomeMinutes } = form.elements;
          await post('/api/cards', {
            morning: morning.value,
            afternoon: afternoon.value,
            evening: evening.value,
            signature: signature.value,
            breakMinutes: breakMinutes.valueAsNumber,
            welcomeMinutes: welcomeMinutes.valueAsNumber,
          });
          line.say('Saved.', 'good');
        });
      },
      oninput: () => line.say(''),
    },
    text('morning', 'Greeting in the morning'),
    text('afternoon', 'Greeting in the afternoon'),
    text('evening', 'Greeting in the evening'),
    text('signature', 'Signature under every card (can be empty)'),
    minutes('welcomeMinutes', 'Greeting when the TV is turned on'),
    minutes('breakMinutes', 'Break between episodes'),
    make('button', {}, 'Save the cards'),
  );
  return make('div', {}, make('h2', {}, 'Cards on the TV'), form, line);
}
