// The Now Playing bar: what the TV does, its last problems, and three buttons. It makes itself new all the time.
import { dayName, get, make, messageLine, onTheClock, post, run } from './page.js';

const USUAL_REFRESH_MS = 5_000;

const DOING = {
  loading: 'The TV gets it ready.',
  waiting: 'The TV shows “One moment...” until it is ready.',
  menu: 'Somebody has opened the maintenance menu on the TV.',
};

const WHY = {
  'catch-up': 'Morning catch-up: this Must-See show was missed today.',
  overnight: 'The Overnight Comfort Fallback Show, as nothing is scheduled now.',
  backup: 'The Backup Comfort Show stands in.',
};

const WAITS_FOR = {
  'no-link': 'The TV waits: there is no install link of Codename: Kaiju yet.',
  away: 'The TV waits: Codename: Kaiju does not answer. It goes on by itself once it does.',
  refused: 'The TV waits: Codename: Kaiju does not know the install link any more. Put in a new one below.',
  resting: 'The TV waits: no show has anything that plays. It tries again in a few minutes.',
  nothing: 'The TV waits: nothing is scheduled now, and no fallback show is chosen.',
};

const tv = make('p', { id: 'tv-state' });
const title = make('p', { id: 'now-title' });
const length = make('progress', { hidden: true });
const about = make('p', { className: 'quiet' });
const next = make('p', { className: 'quiet' });
const skip = button('Skip Episode', () => post('/api/skip', { playId: last.play.playId }));
const change = button('Switch Now', () => post('/api/switch', {}));
const subtitles = button('Turn subtitles off', () => post('/api/subtitles', { on: !last.subtitlesOn }));
const answer = messageLine();
const presses = make('ul', { id: 'presses', className: 'quiet', ariaLive: 'polite' });
const problem = make('p', { id: 'last-problem' });
const list = make('ul');
const problems = make('details', { id: 'problems' }, make('summary', {}, 'The last problems'), list);
const trouble = messageLine();

document.querySelector('#now').append(
  make('h2', {}, 'Now playing'),
  trouble,
  tv,
  title,
  length,
  about,
  next,
  make('div', { className: 'buttons' }, skip, change, subtitles),
  answer,
  presses,
  problem,
  problems,
);

/** What the server said last. */
let last = null;
let again;
look();
document.addEventListener('visibilitychange', () => document.hidden || look());

async function look() {
  clearTimeout(again);
  if (!document.hidden) {
    try {
      draw(await get('/api/now'));
      trouble.say('');
    } catch (error) {
      // What the page knew before can be long over.
      trouble.say(error.message, 'bad');
    }
  }
  clearTimeout(again);
  again = setTimeout(look, last?.refreshMs ?? USUAL_REFRESH_MS);
}

function button(text, ask) {
  const element = make('button', { type: 'button', disabled: true }, text);
  element.onclick = async () => {
    answer.say('');
    await run(element, answer, async () => draw(await ask()));
    if (last) draw(last);
  };
  return element;
}

function draw(now) {
  last = now;
  const { play } = now;
  const isOn = now.tv.state === 'on';
  tv.textContent = {
    on: () => `The TV has been on since ${when(now.tv.since)}.`,
    asleep: () => `The TV has been asleep since ${when(now.tv.since)}.`,
    never: () => 'The TV has not said anything yet.',
  }[now.tv.state]();
  tv.className = isOn ? 'good' : 'quiet';

  title.textContent = play ? `${play.startsAt || now.tv.doing !== 'playing' ? 'Up next: ' : ''}${episode(play)}` : '';
  const hasLength = isOn && play?.durationMs > 0;
  length.hidden = !hasLength;
  if (hasLength) Object.assign(length, { max: play.durationMs, value: play.positionMs, ariaLabel: 'How far the episode is' });
  about.textContent = isOn ? [hasLength && howFar(play), play && starts(now), WHY[play?.why], !play && waits(now)].filter(Boolean).join(' ') : '';
  next.textContent = now.next ? `Then ${now.next.startsAt ? `at ${when(now.next.startsAt)}` : ''}: ${episode(now.next)}`.replace(' :', ':') : '';

  skip.disabled = !play;
  change.disabled = !isOn;
  subtitles.disabled = false;
  subtitles.textContent = now.subtitlesOn ? 'Turn subtitles off' : 'Turn subtitles on';
  replace(presses, [
    pressed('Skip Episode', now.presses.skip),
    pressed('Switch Now', now.presses.switch),
    pressed(now.subtitlesOn ? 'Subtitles on' : 'Subtitles off', now.presses.subtitles),
  ].filter(Boolean));

  const [newest] = now.problems;
  problem.textContent = newest ? `Last problem, ${described(newest)}` : 'No problems so far.';
  problem.className = newest ? '' : 'quiet';
  problems.hidden = now.problems.length < 2;
  replace(list, now.problems.map(described));
}

function howFar({ positionMs, durationMs }) {
  return `${Math.floor(positionMs / 60_000)} of ${Math.round(durationMs / 60_000)} minutes.`;
}

function starts({ tv: { doing }, play: { startsAt } }) {
  if (doing === 'playing') return '';
  if (startsAt) return `It starts at ${when(startsAt)}.`;
  return DOING[doing] ?? 'It starts as soon as it is ready.';
}

function waits({ tv: { doing }, waitsFor }) {
  // Right after a change the TV has not asked yet what to play.
  return doing === 'menu' ? DOING.menu : (WAITS_FOR[waitsFor] ?? 'The TV will ask in a moment what to play.');
}

/** One line for a click of today, `null` when there is none. */
function pressed(name, press) {
  if (!press || press.at.date !== last.today) return null;
  const heard = `${name}: asked for at ${when(press.at)}.`;
  if (press.missed) return `${heard} The TV went to sleep before it did it.`;
  if (press.doneAt) return `${heard} The TV did it at ${when(press.doneAt)}.`;
  return `${heard} ${last.tv.state === 'on' ? 'The TV does it in a few seconds.' : 'The TV does it when it is on again.'}`;
}

function described({ at, what, episode: which }) {
  return `${when(at)}: ${which ? `${episode(which)}. ` : ''}${what}`;
}

function episode({ show, season, episode, title }) {
  return `${show}, season ${season}, episode ${episode}${title ? `: ${title}` : ''}`;
}

/** `9:13 AM` for today, else with the day. */
function when({ date, time }) {
  return date === last.today ? onTheClock(time) : `${dayName(date)}, ${onTheClock(time)}`;
}

/** Puts texts in a list only when they changed, so that nothing jumps and a screen reader stays quiet. */
function replace(list, texts) {
  if (texts.join('\n') === [...list.children].map((line) => line.textContent).join('\n')) return;
  list.replaceChildren(...texts.map((text) => make('li', {}, text)));
}
