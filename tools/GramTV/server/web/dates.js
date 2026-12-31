// Dates (`2026-03-02`) and times (`21:30`), as the server writes them.

const DAY = 24 * 60 * 60_000;

const at = (date) => Date.parse(`${date}T00:00Z`);
const textOf = (moment) => new Date(moment).toISOString().slice(0, 10);

export const addDays = (date, days) => textOf(at(date) + days * DAY);

export const daysBetween = (from, to) => (at(to) - at(from)) / DAY;

/** The Monday of the week a date is in. */
export const mondayOf = (date) => addDays(date, -((new Date(at(date)).getUTCDay() + 6) % 7));

/** So many dates in a row. */
export const datesFrom = (date, count) => Array.from({ length: count }, (_, day) => addDays(date, day));

export const firstOfMonth = (date) => `${date.slice(0, 8)}01`;

/** The first of the month that is so many months away. */
export function addMonths(date, months) {
  const first = new Date(at(firstOfMonth(date)));
  return textOf(first.setUTCMonth(first.getUTCMonth() + months));
}

const named = (options) => {
  const format = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', ...options });
  return (date) => format.format(at(date));
};

/** `Monday` */
export const weekday = named({ weekday: 'long' });
/** `March 2` */
export const dayOfMonth = named({ month: 'long', day: 'numeric' });
/** `Mar 2` */
export const shortDay = named({ month: 'short', day: 'numeric' });
/** `March 2026` */
export const monthName = named({ month: 'long', year: 'numeric' });

/** `March 30 to April 5` for the week that begins on a Monday. */
export function weekName(monday) {
  const sunday = addDays(monday, 6);
  const isOneMonth = monday.slice(0, 7) === sunday.slice(0, 7);
  return `${dayOfMonth(monday)} to ${isOneMonth ? Number(sunday.slice(8)) : dayOfMonth(sunday)}`;
}

/** Minutes since midnight. */
export const minutesOf = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

/** `09:30` from the minutes since midnight, also of the next day. */
export function timeAt(minutes) {
  const two = (number) => String(number).padStart(2, '0');
  return `${two(Math.floor(minutes / 60) % 24)}:${two(minutes % 60)}`;
}

/** From when to when a block goes, in minutes since the midnight its date begins with. */
export function spanOf({ start, end }) {
  const from = minutesOf(start);
  const to = minutesOf(end);
  return { from, to: to > from ? to : to + 24 * 60 };
}

/** `Monday`, `Monday and Friday`, `Monday to Friday` or `every day`, for dates of one week in order. */
export function daysName(dates) {
  if (dates.length === 7) return 'every day';
  const names = dates.map(weekday);
  if (names.length > 2 && daysBetween(dates[0], dates.at(-1)) === dates.length - 1) return `${names[0]} to ${names.at(-1)}`;
  return new Intl.ListFormat('en-US').format(names).replace(', and ', ' and ');
}
