// The poster of a show, and shows as a wall of posters.
import { make } from './page.js';

/** Its space is reserved before the picture comes, and the name stands there when none does. */
export function poster({ id, name }) {
  const place = make('span', { className: 'poster' });
  const picture = make('img', { alt: '', width: 200, height: 300, draggable: false });
  picture.onerror = () => place.replaceChildren(make('span', { ariaHidden: 'true' }, name));
  picture.src = `https://images.metahub.space/poster/small/${encodeURIComponent(id)}/img`;
  place.append(picture);
  return place;
}

/** Shows side by side. A click on one gives it to `pick`; `marks` gives the small buttons on its poster. */
export function posterCards(shows, pick, marks) {
  // Where several shows have one name, the year is what tells them apart.
  const plain = ({ name }) => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const isShared = (show) => shows.filter((other) => plain(other) === plain(show)).length > 1;
  return make(
    'ul',
    { className: 'cards' },
    ...shows.map((show) => {
      const card = make(
        'button',
        { type: 'button', className: 'card', title: show.name, onclick: () => pick(show) },
        poster(show),
        make('span', { className: 'card-name' }, show.name),
        make('span', { className: isShared(show) ? 'card-year shared' : 'card-year' }, show.year),
      );
      Object.assign(card.dataset, { id: show.id, year: show.year });
      return make('li', {}, card, make('span', { className: 'marks' }, ...marks(show)));
    }),
  );
}
