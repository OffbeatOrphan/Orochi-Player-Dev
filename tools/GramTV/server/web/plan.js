// The shows of "Build my week", their marks and the hours. They are kept on the server for the next time.
import { get, icon, make, post } from './page.js';
import { say } from './said.js';

const FAVORITE = 'Favorite: in the peak hours, and more often than the others';
export const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];

let plan = { shows: [], from: '08:00', to: '22:00', peakFrom: '17:00', peakTo: '21:00', inARow: 1, breakMinutes: 3 };
const listeners = [];
let saving = Promise.resolve();

export const planNow = () => plan;

/** `tell` runs with every change. */
export const onPlan = (tell) => listeners.push(tell);

export async function loadPlan() {
  plan = await get('/api/plan');
  told();
}

function told() {
  for (const star of document.querySelectorAll('.star[data-id]')) star.ariaPressed = String(isFavorite(star.dataset.id));
  listeners.forEach((tell) => tell());
}

/** Changes it at once on the page, and then on the server, one change after the other. */
export function changePlan(more) {
  const sent = (plan = { ...plan, ...more });
  told();
  saving = saving
    .then(() => post('/api/plan', { ...sent, shows: sent.shows.map(({ id, isFavorite, mustWatch }) => ({ id, isFavorite, mustWatch })) }))
    .then(
      (kept) => {
        // How long the episodes of a new show are is only known now.
        if (plan === sent) (plan = kept), told();
      },
      (error) => say(error.message, null, 'bad'),
    );
  return saving;
}

export const isPicked = (id) => plan.shows.some((show) => show.id === id);
const isFavorite = (id) => plan.shows.some((show) => show.id === id && show.isFavorite);

export function pickShow(show, more = {}) {
  if (isPicked(show.id)) return changeShow(show.id, more);
  const { id, name, year } = show;
  return changePlan({ shows: [...plan.shows, { id, name, year, minutes: null, isFavorite: false, mustWatch: null, ...more }] });
}

export const leaveOut = (id) => changePlan({ shows: plan.shows.filter((show) => show.id !== id) });

export const changeShow = (id, more) => changePlan({ shows: plan.shows.map((show) => (show.id === id ? { ...show, ...more } : show)) });

/** The star of a show. One that is not picked for the week yet is picked with it. */
export function starButton(show, text = '') {
  const star = make(
    'button',
    {
      type: 'button',
      className: 'mark star',
      title: FAVORITE,
      ariaLabel: `${show.name}: ${FAVORITE}`,
      ariaPressed: String(isFavorite(show.id)),
      onclick: () => pickShow(show, { isFavorite: !isFavorite(show.id) }),
    },
    icon('star'),
    text,
  );
  star.dataset.id = show.id;
  return star;
}
