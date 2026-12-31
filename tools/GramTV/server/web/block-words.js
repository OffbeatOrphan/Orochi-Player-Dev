// How a block is told: the same words in every view.
import { dayName, make, onTheClock } from './page.js';

/**
 * What Lock In says about a block, with a kind for its look. `season` is the one of its show that is being looked through
 * for this very block, when that is so.
 */
export function lockWords({ lock, over, episodes, season }) {
  if (lock === 'nothing') return ['Nothing to play', 'bad'];
  if (lock === 'locked') return ['✓ Locked in', 'good'];
  if (lock === 'checking') {
    const ready = episodes.filter(({ checked }) => checked).length;
    if (season) return [ready ? `${ready} of ${episodes.length} ready, looking` : `Looking: season ${season}`, 'busy'];
    return ready ? [`${ready} of ${episodes.length} ready`, 'quiet'] : ['Waiting', 'quiet'];
  }
  return over ? ['Over', 'quiet'] : ['Not locked in', 'quiet'];
}

/** The blocks, with the season on the one that Lock In works on now: the first of its show that is not done. */
export function withSeason(blocks, { running, asks, newest }) {
  const now = running ? (asks ?? newest) : null;
  const own = now && blocks.find(({ lock, showId }) => lock === 'checking' && showId === now.showId);
  return own ? blocks.map((block) => (block === own ? { ...block, season: now.season } : block)) : blocks;
}

/** `on Monday, March 2 at 9:00 AM`, when a block with nothing to play has its next look. */
export function looksAgain({ date, time }) {
  return `on ${dayName(date)} at ${onTheClock(time)}`;
}

/** `7:00 to 8:30 AM`, and `11:00 AM to 1:00 PM` */
export function timesOf({ start, end }) {
  const [from, to] = [onTheClock(start), onTheClock(end)];
  return `${from.slice(-2) === to.slice(-2) ? from.slice(0, -3) : from} to ${to}`;
}

/** Everything about a block in one line, for the pointer that rests on it and for a screen reader. */
export function blockTitle(block) {
  const { show, start, end, mustSee } = block;
  const words = [show, `${onTheClock(start)} to ${onTheClock(end)}`, lockWords(block)[0].replace('✓ ', '')];
  if (mustSee) words.splice(2, 0, 'Must-watch');
  return words.join(', ');
}

/** `✓ S1 E4`, the check green, once Codename: Kaiju came up with a video for it. */
export function episodeMark({ season, episode, title, checked, used }, withTitle = false) {
  const mark = make('span', { className: used ? 'episode used' : 'episode', title });
  if (checked) mark.append(make('span', { className: 'good', role: 'img', ariaLabel: 'Checked:' }, '✓'), ' ');
  mark.append(withTitle ? `Season ${season}, episode ${episode}: ${title}` : `S${season} E${episode}`);
  return mark;
}

/** One colour for each show, so that a week can be read at a glance. */
export function hueOf(showId) {
  return Math.round(((Number(showId.replace(/\D/g, '')) * 0.618034) % 1) * 360);
}
