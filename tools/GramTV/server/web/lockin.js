// How far Lock In is, and its pace.
import { addDays } from './dates.js';
import { dayName, make, messageLine, post, run } from './page.js';

const STANDING = {
  tv: 'It waits while an episode for the TV is prepared.',
  away: 'Codename: Kaiju does not answer. It goes on by itself once it does.',
  refused: 'Codename: Kaiju does not know the install link any more. It goes on once there is a new one below.',
  'no-link': 'There is no install link any more. It goes on once there is a new one below.',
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
  const perDay = make('input', { type: 'number', name: 'perDay', min: 1, max: 10_000, required: true });
  const now = make('summary', {}, 'Pace of Lock In');
  const form = make(
    'form',
    {
      onsubmit(event) {
        event.preventDefault();
        run(form, line, async () => {
          await post('/api/lock-in/pace', { pauseSeconds: pause.valueAsNumber, perDay: perDay.valueAsNumber });
          line.say('Saved.', 'good');
          changed();
        });
      },
    },
    make('label', {}, 'Seconds between two checks', pause),
    make('label', {}, 'Most checks in a day', perDay),
    make('button', {}, 'Save the pace'),
  );
  const pace = make('details', {}, now, form, make('p', { className: 'quiet' }, 'Each check costs searches at the indexers, and those have a limit for each day.'));

  let said = null;
  return Object.assign(make('section', { className: 'lock-in', ariaLabel: 'Lock In' }), {
    update({ lockIn, today }) {
      progress.hidden = !lockIn.running;
      text.textContent = `Locking in: ${lockIn.checked} of ${lockIn.total} checked.`;
      bar.max = Math.max(1, lockIn.total);
      bar.value = lockIn.checked;
      const words =
        lockIn.standing === 'limit'
          ? `The ${lockIn.perDay} checks of today are used up. It goes on by itself tomorrow, ${dayName(addDays(today, 1))}, at 12:00 AM.`
          : (STANDING[lockIn.standing] ?? '');
      if (words !== said) standing.say((said = words), ['refused', 'no-link'].includes(lockIn.standing) ? 'bad' : 'quiet');
      now.textContent = `Pace of Lock In: ${lockIn.pauseSeconds} seconds between checks, ${lockIn.perDay} a day at most, ${lockIn.today} today`;
      // Not while they are being changed.
      if (pace.open) return;
      pause.value = lockIn.pauseSeconds;
      perDay.value = lockIn.perDay;
    },
    parts: [progress, pace, line],
  });
}
