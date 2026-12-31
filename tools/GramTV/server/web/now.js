// The bar at the bottom: what the TV does, how far it is, and what can be done about it. It makes itself new all the time.
import { closed, opened } from './layers.js';
import { dayName, get, icon, make, onTheClock, post } from './page.js';
import { poster } from './poster.js';
import { say } from './said.js';

const USUAL_REFRESH_MS = 5_000;

const DOING = {
  loading: 'The TV gets it ready.',
  waiting: 'The TV shows “One moment...” until it is ready.',
  menu: 'Somebody has opened the maintenance menu on the TV.',
};

const WHY = {
  'catch-up': 'It was missed today, so it plays first.',
  'safety-net': 'From the safety net.',
};

const WAITS_FOR = {
  'no-link': 'The TV waits: there is no install link of Codename: Kaiju yet. Put it in the settings.',
  away: 'The TV waits: Codename: Kaiju does not answer. It goes on by itself once it does.',
  refused: 'The TV waits: Codename: Kaiju does not know the install link any more. Put in a new one in the settings.',
  resting: 'The TV waits: no show has anything that plays. It tries again in a few minutes.',
  nothing: 'The TV waits: nothing is scheduled now, and the safety net is empty.',
};

const art = make('div', { className: 'now-poster' });
const title = make('p', { id: 'now-title' });
const about = make('p', { id: 'now-about', className: 'quiet' });
const length = make('progress', { hidden: true, ariaLabel: 'How far the episode is' });
const skip = button('Skip this episode', 'Ends this episode and plays the next one right away.', () => post('/api/skip', { playId: last.play.playId }));
const skipBreak = button('Skip with Up Next', 'Ends this episode and shows the Up Next break countdown before the next one.', () => post('/api/skip', { playId: last.play.playId, withBreak: true }));
const change = button('Go to what is on now', 'Leaves this episode and plays what the schedule has for this moment.', () => post('/api/switch', {}));
const subtitles = button('', 'Turns the words at the bottom of the TV’s picture on or off.', () => post('/api/subtitles', { on: !last.subtitlesOn }));
const list = make('ul', {});
const problems = make(
  'section',
  { id: 'problems', ariaLabel: 'The last problems', hidden: true },
  make('button', { type: 'button', className: 'round-button close', ariaLabel: 'Close', title: 'Close', onclick: shut }, icon('close')),
  make('h2', {}, 'The last problems'),
  list,
);
const open = make('button', { type: 'button', className: 'link', id: 'show-problems', onclick: show });

document.querySelector('#now').append(length, art, make('div', { className: 'now-words' }, title, about), open, skip, skipBreak, change, subtitles, problems);

/** What the server said last. */
let last = null;
let shownPoster = null;
let again;
look();
document.addEventListener('visibilitychange', () => document.hidden || look());

async function look() {
  clearTimeout(again);
  if (!document.hidden) {
    try {
      draw(await get('/api/now'));
    } catch (error) {
      // What the page knew before can be long over.
      title.textContent = error.message;
      title.className = 'bad';
      about.textContent = '';
      length.hidden = true;
    }
  }
  clearTimeout(again);
  again = setTimeout(look, last?.refreshMs ?? USUAL_REFRESH_MS);
}

function button(text, title, ask) {
  const element = make('button', { type: 'button', className: 'second-button', title, hidden: true }, text);
  element.onclick = async () => {
    element.disabled = true;
    try {
      draw(await ask());
      say(last.tv.state === 'on' ? `${element.dataset.name ?? text}: the TV does it in a few seconds.` : 'The TV does it when it is on again.');
    } catch (error) {
      say(error.message, null, 'bad');
    } finally {
      element.disabled = false;
    }
  };
  return element;
}

function show() {
  if (!problems.hidden) return shut();
  problems.hidden = false;
  opened(problems, shut, (target) => open.contains(target));
}

function shut() {
  problems.hidden = true;
  closed(problems);
}

function draw(now) {
  last = now;
  const { play, tv } = now;
  const isOn = tv.state === 'on';
  const isPlaying = isOn && play && !play.startsAt && tv.doing === 'playing';

  title.className = '';
  if (tv.state === 'never') title.textContent = 'The TV has not said anything yet.';
  else if (!isOn) title.textContent = `The TV has been off since ${when(tv.since)}.`;
  else if (play) title.textContent = `${isPlaying ? '' : 'Up next: '}${episode(play)}`;
  else title.textContent = waits(now);
  about.textContent = isOn && play ? [pressed(now.presses), howFar(play), !isPlaying && starts(now), WHY[play.why], then(now.next)].filter(Boolean).join(' ') : '';

  const hasLength = isPlaying && play.durationMs > 0;
  length.hidden = !hasLength;
  if (hasLength) Object.assign(length, { max: play.durationMs, value: play.positionMs });

  const picture = isOn && play ? play.showId : null;
  if (picture !== shownPoster) art.replaceChildren(...((shownPoster = picture) ? [poster({ id: picture, name: play.show })] : []));

  skip.hidden = !isOn || !play;
  skipBreak.hidden = !isOn || !play;
  change.hidden = !isOn;
  subtitles.hidden = false;
  subtitles.textContent = now.subtitlesOn ? 'Turn subtitles off' : 'Turn subtitles on';
  subtitles.dataset.name = now.subtitlesOn ? 'Subtitles on' : 'Subtitles off';

  const count = now.problems.length;
  open.hidden = !count;
  open.textContent = count === 1 ? '1 problem' : `${count} problems`;
  if (!count) shut();
  replace(list, now.problems.map(({ at, what, episode: which }) => `${when(at)}: ${which ? `${episode(which)}. ` : ''}${what}`));
}

function howFar({ positionMs, durationMs }) {
  return durationMs > 0 ? `${Math.floor(positionMs / 60_000)} of ${Math.round(durationMs / 60_000)} minutes.` : '';
}

function starts({ tv: { doing }, play: { startsAt } }) {
  if (startsAt) return `It starts at ${when(startsAt)}.`;
  return DOING[doing] ?? 'It starts as soon as it is ready.';
}

function then(next) {
  return next ? `Then ${next.show}${next.startsAt ? ` at ${when(next.startsAt)}` : ''}.` : '';
}

function waits({ tv: { doing }, waitsFor }) {
  // Right after a change the TV has not asked yet what to play.
  return doing === 'menu' ? DOING.menu : (WAITS_FOR[waitsFor] ?? 'The TV will ask in a moment what to play.');
}

/** A click that the TV has not done yet. */
function pressed(presses) {
  const isWaiting = (press) => press && press.at.date === last.today && !press.doneAt && !press.missed;
  if (isWaiting(presses.skip)) return 'The TV is about to skip it.';
  if (isWaiting(presses.switch)) return 'The TV is about to go to what is on now.';
  return '';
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
