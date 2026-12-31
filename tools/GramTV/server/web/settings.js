// The install link of Codename: Kaiju.
import { get, make, messageLine, post, run } from './page.js';

const PROBLEMS = {
  away: 'Codename: Kaiju did not answer the last time.',
  refused: 'Codename: Kaiju does not know this link any more. Copy it again from the Biome’s page.',
};

const state = messageLine();
const line = messageLine();
const link = make('input', { name: 'link', required: true, maxLength: 2000, autocomplete: 'off', spellcheck: false });
const form = make(
  'form',
  {
    onsubmit(event) {
      event.preventDefault();
      line.say('Trying the link…');
      run(form, line, async () => {
        show(await post('/api/hub-link', { link: link.value }));
        link.value = '';
        line.say('Saved.', 'good');
      });
    },
  },
  make('label', { className: 'wide' }, 'Install link of the Biome for this TV', link),
  make('button', {}, 'Save'),
);

document.querySelector('#settings').append(make('h2', {}, 'Codename: Kaiju'), state, form, line);

function show({ hub }) {
  if (!hub) return state.say('No install link yet. The TV waits until there is one.', 'bad');
  if (hub.problem) return state.say(`${hub.host}: ${PROBLEMS[hub.problem]}`, 'bad');
  if (/^(localhost|127\.|\[::1\])/.test(hub.host)) {
    return state.say(`${hub.host} works only on the server itself. The TV needs its address on the home network.`, 'bad');
  }
  state.say(`Connected to ${hub.host}.`, 'good');
}

const look = () => get('/api/settings').then(show, (error) => state.say(error.message, 'bad'));
look();
setInterval(() => document.hidden || look(), 15_000);
