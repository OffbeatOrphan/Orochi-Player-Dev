// What is set once: the install link, the cards on the TV and the pace of Lock In. A choice counts at once.
import { get, make, messageLine, post, run } from './page.js';
import { say } from './said.js';

const PROBLEMS = {
  away: 'did not answer the last time.',
  refused: 'does not know this link any more. Copy it again from the Biome’s page.',
};

const place = document.querySelector('#settings');
/** What the server has now. */
let kept;

try {
  kept = await get('/api/settings');
  const { lockIn } = await get('/api/blocks?to=2000-01-01');
  place.append(linkPart(), cardsPart(), pacePart(lockIn.pauseSeconds));
} catch (error) {
  place.append(make('p', { className: 'bad' }, error.message));
}

function linkPart() {
  const state = messageLine();
  const line = messageLine();
  const link = make('input', { className: 'field', name: 'link', required: true, maxLength: 2000, autocomplete: 'off', spellcheck: false });
  const form = make(
    'form',
    {
      onsubmit(event) {
        event.preventDefault();
        line.say('Trying the link…');
        run(form, line, async () => {
          kept = await post('/api/hub-link', { link: link.value });
          link.value = '';
          line.say('');
          tell();
          say('The install link is saved.');
        });
      },
    },
    make('label', {}, 'Install link of the Biome for this TV', link),
    make('button', { className: 'main-button' }, 'Use this link'),
  );
  const tell = () => state.say(...stateOf(kept.hub));
  tell();
  setInterval(async () => {
    if (document.hidden) return;
    try {
      kept = await get('/api/settings');
      tell();
    } catch (error) {
      state.say(error.message, 'bad');
    }
  }, 15_000);
  return make('section', {}, make('h2', {}, 'Codename: Kaiju'), state, form, line);
}

function stateOf(hub) {
  if (!hub) return ['No install link yet. The TV waits until there is one.', 'bad'];
  if (hub.problem) return [`${hub.host} ${PROBLEMS[hub.problem]}`, 'bad'];
  if (/^(localhost|127\.|\[::1\])/.test(hub.host)) return [`${hub.host} works only on the server itself. The TV needs its address on the home network.`, 'bad'];
  return [`Connected to ${hub.host}.`, 'good'];
}

function cardsPart() {
  const { cards, limits } = kept;
  const text = (name, label) => make('label', {}, label, make('input', { className: 'field', name, value: cards[name], maxLength: limits.letters, autocomplete: 'off' }));
  const minutes = (name, label) =>
    make('label', {}, `${label}, 0 to ${limits.minutes} minutes`, make('input', { type: 'number', name, value: cards[name], min: 0, max: limits.minutes, step: 0.5, required: true }));
  const form = make(
    'form',
    { onsubmit: (event) => event.preventDefault(), onchange: ({ target }) => target.reportValidity() && save(target) },
    text('morning', 'Greeting in the morning'),
    text('afternoon', 'Greeting in the afternoon'),
    text('evening', 'Greeting in the evening'),
    text('signature', 'Signature under every card (can be empty)'),
    minutes('welcomeMinutes', 'How long the greeting stays when the TV is turned on'),
    minutes('breakMinutes', 'Break between two episodes'),
  );
  const fields = Object.keys(cards).map((name) => form.elements[name]);

  /** All of the fields go together. Undo puts back those from before. */
  async function save({ labels }) {
    const before = kept.cards;
    const now = Object.fromEntries(fields.map((field) => [field.name, field.type === 'number' ? field.valueAsNumber : field.value]));
    try {
      kept = await post('/api/cards', now);
      say(`Saved: ${labels[0].firstChild.textContent.toLowerCase()}.`, async () => {
        kept = await post('/api/cards', before);
        for (const field of fields) field.value = kept.cards[field.name];
      });
    } catch (error) {
      say(error.message, null, 'bad');
    }
  }
  return make('section', {}, make('h2', {}, 'Cards on the TV'), form);
}

function pacePart(pauseSeconds) {
  let before = pauseSeconds;
  const pause = make('input', { type: 'number', name: 'pauseSeconds', min: 0, max: 3600, required: true, value: pauseSeconds, onchange: () => pause.reportValidity() && save() });
  async function save() {
    const old = before;
    const now = pause.valueAsNumber;
    try {
      await post('/api/lock-in/pace', { pauseSeconds: now });
      before = now;
      say('The pace of Lock In is saved.', async () => {
        await post('/api/lock-in/pace', { pauseSeconds: old });
        pause.value = before = old;
      });
    } catch (error) {
      say(error.message, null, 'bad');
    }
  }
  return make(
    'section',
    {},
    make('h2', {}, 'Lock In'),
    make('label', {}, 'Seconds of rest after a check', pause),
    make('p', { className: 'quiet' }, 'Each check costs searches, and too many at once are refused. After one that found nothing, the rest is twice as long.'),
  );
}
