import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Poster } from './Poster';
import { savedSearch, search, warmUp, type Title } from './titan';
import { useSavedThenFresh } from './useSavedThenFresh';

/** How long typing must rest before a search goes out. */
const REST = 100;

export function SearchPage({ onPick }: { onPick: (title: Title) => void }) {
  const [typed, setTyped] = useState('');
  const words = typed.trim();
  const { value, problem } = useSavedThenFresh(
    words || null,
    { saved: () => savedSearch(words), fresh: () => search(words) },
    REST,
  );
  const page = useRef<HTMLElement>(null);

  // What was found stays until the answer to the next words is there.
  const [last, setLast] = useState<Title[]>();
  if (value && value !== last) setLast(value);
  if ((!words || problem) && last) setLast(undefined);
  const titles = value ?? last;

  useEffect(() => {
    warmUp().catch(() => {});
  }, []);

  /** Arrow keys walk the box and the results as they stand on the screen. */
  function walk(event: KeyboardEvent) {
    const cards = [...page.current!.querySelectorAll<HTMLElement>('.card')];
    const at = cards.indexOf(document.activeElement as HTMLElement);
    const inBox = at < 0;
    if (inBox && event.key !== 'ArrowDown') return;
    const columns = Math.max(1, cards.filter((card) => card.offsetTop === cards[0].offsetTop).length);
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: inBox ? 1 : columns }[event.key];
    if (!step) return;
    event.preventDefault();
    if (at + step < 0) page.current!.querySelector<HTMLElement>('.search-box')!.focus();
    else cards[at + step]?.focus();
  }

  return (
    <main className="search-page" ref={page} onKeyDown={walk}>
      <input
        type="search"
        className="search-box"
        aria-label="Search movies and series"
        placeholder="Search movies and series"
        autoFocus
        value={typed}
        onChange={(event) => setTyped(event.target.value)}
      />
      {problem && (
        <p className="notice" role="alert">
          {problem}
        </p>
      )}
      {value?.length === 0 && (
        <p className="notice" role="status">
          Nothing found for “{words}”.
        </p>
      )}
      <ul className="cards">
        {titles?.map((title) => (
          <li key={`${title.kind}-${title.id}`}>
            <button type="button" className="card" onClick={() => onPick(title)}>
              <Poster title={title} />
              <span className="card-name">{title.name}</span>
              <span className="card-year">{title.year}</span>
            </button>
          </li>
        ))}
      </ul>
    </main>
  );
}
