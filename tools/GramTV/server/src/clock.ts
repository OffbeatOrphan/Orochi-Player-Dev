// Dates (`2026-03-08`) and times (`21:30`) as the clock on the wall of this home shows them, and the moments they stand for.

/** Now, in milliseconds. Tests set their own. */
export interface Clock {
  now(): number;
}

const MINUTE = 60_000;

/** A date and time as one number that only knows the clock on the wall, so that two of them compare and subtract. */
export function wall(date: string, time: string): number {
  return Date.parse(`${date}T${time}Z`);
}

function wallAt(moment: number): number {
  const at = new Date(moment);
  return Date.UTC(at.getFullYear(), at.getMonth(), at.getDate(), at.getHours(), at.getMinutes());
}

/**
 * When the clock on the wall comes to this date and time.
 *
 * In the night the clocks go back it shows an hour twice: the first one counts. In the night they go forward it skips
 * an hour: a time within it is the moment of the jump. So a later time on the wall is never an earlier moment.
 */
export function momentOf(date: string, time: string): number {
  const wanted = wall(date, time);
  let moment = new Date(`${date}T${time}`).getTime();
  while (wallAt(moment - MINUTE) >= wanted) moment -= MINUTE;
  return moment;
}

export function dateOf(moment: number): string {
  return new Date(wallAt(moment)).toISOString().slice(0, 10);
}

/** `21:30`, as the clock on the wall shows a moment. */
export function timeOf(moment: number): string {
  return new Date(wallAt(moment)).toISOString().slice(11, 16);
}

export function addDays(date: string, days: number): string {
  return new Date(wall(date, '00:00') + days * 24 * 60 * MINUTE).toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return (wall(to, '00:00') - wall(from, '00:00')) / (24 * 60 * MINUTE);
}

/** The Monday of the week a date is in. */
export function mondayOf(date: string): string {
  return addDays(date, -((new Date(wall(date, '00:00')).getUTCDay() + 6) % 7));
}

/** A date that is on the calendar: 30 February is none. */
export function isDate(text: unknown): text is string {
  if (typeof text !== 'string' || !/^2\d{3}-\d\d-\d\d$/.test(text)) return false;
  const at = wall(text, '00:00');
  return !Number.isNaN(at) && new Date(at).toISOString().startsWith(text);
}

export function isTime(text: unknown): text is string {
  return typeof text === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(text);
}
