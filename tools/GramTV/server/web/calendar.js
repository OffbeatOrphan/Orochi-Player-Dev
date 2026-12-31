// The schedule: what is on, a new block, and the check of an episode.
import { dayName, get, make, messageLine, onTheClock, post, run, showName } from './page.js';
import { showPicker } from './show-picker.js';

const CHECKS = {
  available: ['Codename: Kaiju has something to play for it.', 'good'],
  nothing: ['Codename: Kaiju has nothing to play for it.', 'bad'],
  away: ['Codename: Kaiju did not answer. Try again in a minute.', 'bad'],
  refused: ['Codename: Kaiju does not know the install link any more.', 'bad'],
  'no-link': ['There is no install link of Codename: Kaiju yet.', 'bad'],
  busy: ['An episode for the TV is being prepared. Try again in a minute.', 'quiet'],
};

const schedule = make('div', { id: 'schedule' });
const chosen = make('div', { id: 'chosen' });
document.querySelector('#calendar').append(
  make('h2', {}, 'Schedule'),
  schedule,
  make('h2', {}, 'Add a show'),
  showPicker(({ id }) => choose(id)),
  chosen,
);

let today = '';
draw().catch((error) => schedule.replaceChildren(make('p', { className: 'bad' }, error.message)));

async function draw() {
  const answer = await get('/api/blocks');
  today = answer.today;
  if (!answer.blocks.length) return schedule.replaceChildren(make('p', { className: 'quiet' }, 'Nothing is on yet.'));
  const days = Map.groupBy(answer.blocks, (block) => block.date);
  schedule.replaceChildren(
    ...[...days].flatMap(([date, blocks]) => [
      make('h3', {}, date === today ? `Today, ${dayName(date)}` : dayName(date)),
      make('ul', {}, ...blocks.map((block) => make('li', {}, describe(block)))),
    ]),
  );
}

function describe({ start, end, show, year }) {
  return `${onTheClock(start)} to ${onTheClock(end)}: ${showName({ name: show, year })}`;
}

async function choose(id) {
  const line = messageLine();
  chosen.replaceChildren(line);
  line.say('Getting its episodes…');
  try {
    const show = await get(`/api/show?id=${encodeURIComponent(id)}`);
    chosen.replaceChildren(make('h3', {}, showName(show)), blockForm(show), checkForm(show));
  } catch (error) {
    line.say(error.message, 'bad');
  }
}

function blockForm(show) {
  const line = messageLine();
  const date = make('input', { type: 'date', name: 'date', required: true, min: today, value: today });
  const start = make('input', { type: 'time', name: 'start', required: true });
  const end = make('input', { type: 'time', name: 'end', required: true });
  const form = make(
    'form',
    {
      onsubmit(event) {
        event.preventDefault();
        run(form, line, async () => {
          const wanted = { showId: show.id, date: date.value, start: start.value, end: end.value };
          const { block } = await post('/api/blocks', wanted);
          line.say(`Added on ${dayName(block.date)}, ${describe(block)}.`, 'good');
          await draw();
        });
      },
    },
    make('label', {}, 'Date', date),
    make('label', {}, 'From', start),
    make('label', {}, 'To', end),
    make('button', {}, 'Add to the schedule'),
  );
  return make('div', {}, form, line);
}

function checkForm({ id, episodes, next }) {
  const line = messageLine();
  const isNext = ({ season, episode }) => season === next.season && episode === next.episode;
  const which = make(
    'select',
    { name: 'episode', onchange: () => line.say('') },
    ...episodes.map((episode, at) =>
      make(
        'option',
        { value: at, selected: isNext(episode) },
        `Season ${episode.season}, episode ${episode.episode}: ${episode.title}`,
      ),
    ),
  );
  const form = make(
    'form',
    {
      onsubmit(event) {
        event.preventDefault();
        const { season, episode } = episodes[which.value];
        line.say('Asking Codename: Kaiju. This can take a minute…');
        run(form, line, async () => {
          const { state } = await post('/api/check', { showId: id, season, episode });
          line.say(...CHECKS[state]);
        });
      },
    },
    make('label', { className: 'wide' }, 'Is there something to play for an episode?', which),
    make('button', {}, 'Check'),
  );
  return make('div', {}, form, line);
}
