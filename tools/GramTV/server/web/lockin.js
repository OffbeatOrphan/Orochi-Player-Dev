// Lock In: one button with a line under it that says what goes on.
import { looksAgain } from './block-words.js';
import { make, messageLine, post, run } from './page.js';

const STANDING = {
  tv: 'Waits while an episode for the TV is prepared.',
  away: 'Codename: Kaiju does not answer. It goes on by itself.',
  refused: 'Codename: Kaiju does not know the install link any more. Put in a new one in the settings.',
  'no-link': 'There is no install link any more. Put in a new one in the settings.',
  outdated: 'Codename: Kaiju needs an update before episodes can be checked. It goes on by itself after that.',
  slow: 'Codename: Kaiju cannot tell yet about what is left. It is tried again later.',
};

/** `changed` runs after something was changed here, and `dates` gives the first and the last date to lock in. */
export function lockInBar(changed, dates) {
  const line = messageLine();
  const start = make('button', { type: 'button', className: 'second-button', onclick: () => begin(...dates()) }, 'Lock In');
  const stop = make(
    'button',
    { type: 'button', className: 'second-button', onclick: () => run(stop, line, async () => (await post('/api/lock-in/stop', {}), changed())) },
    'Stop',
  );
  const count = make('p', { id: 'lock-in-count', className: 'quiet' });
  const bar = make('progress', { ariaLabel: 'Episodes that are ready' });
  /** A problem of the last click stays until the next one. */
  let problem = '';

  function begin(from, to) {
    problem = '';
    return run(start, line, async () => {
      try {
        await post('/api/lock-in', { from, to });
      } catch (error) {
        problem = error.message;
      }
      await changed();
    });
  }

  return Object.assign(make('div', { className: 'lock-in' }, start, stop, make('div', {}, line, count, bar)), {
    start: begin,
    update({ lockIn, blocks }) {
      const { running, standing, isFull, checked, total, asks, newest, tried, leftMs } = lockIn;
      start.hidden = running;
      stop.hidden = bar.hidden = count.hidden = !running;
      Object.assign(bar, { max: Math.max(1, total), value: checked });
      // It moves with every check. While nothing shows it yet, nobody knows how long it takes.
      count.textContent = running ? `${checked} of ${total} ready, ${tried} tried.${leftMs === null || standing ? '' : ` ${timeLeft(leftMs)}`}` : '';
      const [text, kind] = words();
      if (text !== line.textContent) line.say(text, kind);

      function words() {
        if (problem) return [problem, 'bad'];
        if (running && standing) return [STANDING[standing], ['refused', 'no-link', 'outdated'].includes(standing) ? 'bad' : 'quiet'];
        if (running) {
          const now = asks ? `Looking for ${nameOf(asks)}…` : newest ? cameOf(newest) : 'It begins…';
          return [isFull ? `Full check: Survey is off in the Hub. ${now}` : now, asks ? 'busy' : 'quiet'];
        }
        const open = blocks.filter(({ over }) => !over);
        const nothing = open.filter(({ lock }) => lock === 'nothing');
        if (nothing.length) {
          const again = nothing.find((block) => block.looksAgain)?.looksAgain;
          return [`${nothing.length === 1 ? '1 block has' : `${nothing.length} blocks have`} nothing that plays.${again ? ` It looks again ${looksAgain(again)}.` : ''}`, 'bad'];
        }
        if (open.length && open.every(({ lock }) => lock === 'locked')) return ['Everything here is ready to play.', 'good'];
        return ['Makes sure every episode can play.', 'quiet'];
      }
    },
  });
}

const nameOf = ({ show, season, episode }) => `${show}, season ${season}, episode ${episode}`;

/** What came of the last check, in the rest before the next one. */
function cameOf(newest) {
  if (newest.found) return `Ready: ${nameOf(newest)}.`;
  return newest.found === null ? `Later again: ${nameOf(newest)}.` : `Nothing for ${nameOf(newest)}. It goes on.`;
}

/** `About 2 hours left.` */
function timeLeft(ms) {
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 2) return 'About a minute left.';
  return minutes < 90 ? `About ${minutes} minutes left.` : `About ${Math.round(minutes / 60)} hours left.`;
}
