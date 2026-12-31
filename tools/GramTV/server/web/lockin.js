// How far Lock In is, what it looks at again, and its pace.
import { looksAgain } from './block-words.js';
import { make, messageLine, post, run } from './page.js';

const STANDING = {
  tv: 'It waits while an episode for the TV is prepared.',
  away: 'Codename: Kaiju does not answer. It goes on by itself once it does.',
  refused: 'Codename: Kaiju does not know the install link any more. It goes on once there is a new one below.',
  'no-link': 'There is no install link any more. It goes on once there is a new one below.',
  slow: 'What is left took Codename: Kaiju more than a minute each. It is asked again later.',
};

/** `changed` runs after something was changed here. `update` gets each new answer of the server. */
export function lockInBar(changed) {
  const text = make('p', {});
  const bar = make('progress', { ariaLabel: 'Checked episodes' });
  // Said aloud only when it changes, unlike the count.
  const standing = messageLine();
  const line = messageLine();
  const stop = make(
    'button',
    { type: 'button', onclick: () => run(stop, line, async () => (await post('/api/lock-in/stop', {}), changed())) },
    'Stop',
  );
  const progress = make('div', { className: 'progress', hidden: true }, text, bar, standing, stop);

  const pause = make('input', { type: 'number', name: 'pauseSeconds', min: 0, max: 3600, required: true });
  const now = make('summary', {}, 'Pace of Lock In');
  const form = make(
    'form',
    {
      onsubmit(event) {
        event.preventDefault();
        run(form, line, async () => {
          await post('/api/lock-in/pace', { pauseSeconds: pause.valueAsNumber });
          line.say('Saved.', 'good');
          changed();
        });
      },
    },
    make('label', {}, 'Seconds of rest after a check', pause),
    make('button', {}, 'Save the pace'),
  );
  const pace = make('details', {}, now, form, make('p', { className: 'quiet' }, 'A green check means that Codename: Kaiju came up with a video, as if somebody had pressed play. Each check costs searches at the indexers, and those refuse when they are asked too fast. So after one that found nothing, the rest is twice as long.'));

  const flagged = make('p', { className: 'bad', hidden: true });

  let said = null;
  return Object.assign(make('section', { className: 'lock-in', ariaLabel: 'Lock In' }), {
    update({ lockIn, blocks }) {
      progress.hidden = !lockIn.running;
      // While it stands still nobody knows.
      const left = lockIn.leftMs === null || lockIn.standing ? '' : ` ${timeLeft(lockIn.leftMs)}`;
      text.textContent = `Locking in: ${lockIn.checked} of ${lockIn.total} checked.${left}`;
      bar.max = Math.max(1, lockIn.total);
      bar.value = lockIn.checked;
      const words = STANDING[lockIn.standing] ?? '';
      if (words !== said) standing.say((said = words), ['refused', 'no-link'].includes(lockIn.standing) ? 'bad' : 'quiet');
      now.textContent = `Pace of Lock In: ${lockIn.pauseSeconds} seconds of rest after a check`;
      tellFlagged(blocks.filter((block) => block.looksAgain));
      // Not while they are being changed.
      if (pace.open) return;
      pause.value = lockIn.pauseSeconds;
    },
    parts: [progress, flagged, pace, line],
  });

  function tellFlagged(blocks) {
    flagged.hidden = !blocks.length;
    if (!blocks.length) return;
    const [next] = blocks.map((block) => block.looksAgain).sort((a, b) => (a.date + a.time < b.date + b.time ? -1 : 1));
    const words = blocks.length === 1 ? ['1 block here has', 'It is', 'itself'] : [`${blocks.length} blocks here have`, 'They are', 'themselves'];
    flagged.textContent = `${words[0]} nothing to play for now. ${words[1]} looked at again by ${words[2]}, next ${looksAgain(next)}.`;
  }
}

/** `About 2 hours left.` */
function timeLeft(ms) {
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 2) return 'About a minute left.';
  return minutes < 90 ? `About ${minutes} minutes left.` : `About ${Math.round(minutes / 60)} hours left.`;
}
