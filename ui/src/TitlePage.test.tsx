import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { App } from './App';
import type { Episode, Title, TitlePage } from './titan';

const MOVIE: Title = { kind: 'movie', id: 1, name: 'Dune', year: '2021', poster: null };
const SERIES: Title = { kind: 'series', id: 1, name: 'Severance', year: '2022', poster: null };
const PAGE: TitlePage = {
  name: 'Dune',
  summary: 'Sand.',
  facts: ['2021', '2 h 35 min'],
  backdrop: 'http://x/back.jpg',
  logo: null,
  seasons: [],
};
const SEASONS = [
  { number: 1, name: 'Season 1' },
  { number: 2, name: 'Season 2' },
];
const episode = (season: number, number: number): Episode => ({
  season,
  number,
  name: `Part ${season}-${number}`,
  summary: '',
  length: '57 min',
  still: null,
});

beforeEach(() => {
  window.scrollTo = vi.fn() as typeof window.scrollTo;
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
});
afterEach(() => {
  cleanup();
  clearMocks();
});

type Answers = Record<string, (args: Record<string, never>) => unknown>;

/** The whole app, with a search made and `name` picked from it. */
async function open(name: string, answers: Answers) {
  const known: Answers = {
    setup_state: () => ({ ready: true, kaijuHost: 'house', problem: null }),
    warm_up: () => null,
    saved_search: () => [MOVIE, SERIES],
    search: () => [MOVIE, SERIES],
    saved_title_page: () => null,
    saved_season: () => null,
    place: () => null,
    prepare: () => null,
    ...answers,
  };
  mockIPC((command, args) => {
    if (!known[command]) throw new Error(`not expected: ${command}`);
    return known[command](args as Record<string, never>);
  });
  render(<App />);
  const user = userEvent.setup();
  await user.type(await screen.findByRole('searchbox'), 'x');
  await user.click(await screen.findByRole('button', { name: new RegExp(name) }));
  return user;
}

test('a movie page shows its facts, its summary and Play', async () => {
  await open('Dune', { title_page: () => PAGE });
  expect(await screen.findByText('2021 · 2 h 35 min')).toBeTruthy();
  expect(screen.getByText('Sand.')).toBeTruthy();
  expect(screen.getByRole('heading').textContent).toBe('Dune');
  expect(screen.getByRole('button', { name: 'Play' })).toBeTruthy();
  expect(screen.queryByRole('combobox')).toBeNull();
});

test('a page seen before is there while the fresh one is still coming', async () => {
  await open('Dune', { saved_title_page: () => PAGE, title_page: () => new Promise(() => {}) });
  expect(await screen.findByText('Sand.')).toBeTruthy();
});

test('Back returns to the search as it was left', async () => {
  const user = await open('Dune', { title_page: () => PAGE });
  await user.click(await screen.findByRole('button', { name: 'Back' }));
  expect(screen.getByRole<HTMLInputElement>('searchbox').value).toBe('x');
  expect(document.activeElement).toBe(screen.getByRole('button', { name: /Dune/ }));
});

test('picking an episode of another season sets what Play plays', async () => {
  const user = await open('Severance', {
    title_page: () => ({ ...PAGE, name: 'Severance', seasons: SEASONS }),
    season: ({ season }) => [episode(season, 1), episode(season, 2)],
  });
  expect(await screen.findByRole('button', { name: 'Play S1 E1' })).toBeTruthy();
  await user.selectOptions(screen.getByRole('combobox', { name: 'Season' }), 'Season 2');
  const list = screen.getByRole('region', { name: 'Episodes' });
  await user.click(await within(list).findByRole('button', { name: /Part 2-2/ }));
  expect(screen.getByRole('button', { name: 'Play S2 E2' })).toBeTruthy();
});

test('a page that cannot be fetched says why', async () => {
  await open('Dune', { title_page: () => Promise.reject('TMDB did not answer.') });
  expect((await screen.findByRole('alert')).textContent).toBe('TMDB did not answer.');
});

test('Play becomes Resume with the time left when mpv closes', async () => {
  let stopped: unknown = null;
  let close = () => {};
  const played: unknown[] = [];
  const user = await open('Severance', {
    title_page: () => ({ ...PAGE, name: 'Severance', seasons: SEASONS }),
    season: ({ season }) => [episode(season, 1)],
    place: () => stopped,
    play: ({ choice }) => {
      played.push(choice);
      return new Promise<void>((done) => (close = done));
    },
  });
  await user.click(await screen.findByRole('button', { name: 'Play S1 E1' }));
  const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Playing…' });
  expect(button.disabled).toBe(true);
  stopped = { at: 600, of: 4800 };
  close();
  expect(await screen.findByRole('button', { name: 'Resume S1 E1 · 1 h 10 min left' })).toBeTruthy();
  expect(played).toEqual([{ kind: 'series', id: 1, name: 'Severance', episode: { season: 1, number: 1 } }]);
});

test('what stops a play is said beside the button, which works again', async () => {
  const user = await open('Dune', { title_page: () => PAGE, play: () => Promise.reject('mpv is not installed.') });
  await user.click(await screen.findByRole('button', { name: 'Play' }));
  expect((await screen.findByRole('alert')).textContent).toBe('mpv is not installed.');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Play' }).disabled).toBe(false);
});

test('Sources lists what there is over the page, and picking one plays it', async () => {
  const played: unknown[] = [];
  const user = await open('Dune', {
    title_page: () => PAGE,
    sources: () => [
      { name: 'Pulse Hunt', details: 'The first that plays' },
      { name: '4K', details: 'Remux' },
    ],
    play: ({ source }) => void played.push(source),
  });
  await user.click(await screen.findByRole('button', { name: 'Sources' }));
  await user.click(await screen.findByRole('button', { name: /4K.*Remux/ }));
  expect(played).toEqual([1]);
  expect(screen.queryByRole('dialog')).toBeNull();
  await user.click(await screen.findByRole('button', { name: 'Play' }));
  expect(played).toEqual([1, undefined]);
});

test('an empty list and a failed one are said in the sheet, and closing it leaves the page', async () => {
  let answer: () => unknown = () => [];
  const user = await open('Dune', { title_page: () => PAGE, sources: () => answer() });
  await user.click(await screen.findByRole('button', { name: 'Sources' }));
  expect(await screen.findByText(/found nothing to play/)).toBeTruthy();
  // A real window moves the focus into the sheet by itself.
  const close = within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' });
  close.focus();
  await user.keyboard('{Escape}');
  expect(screen.getByText('Sand.')).toBeTruthy();
  await user.click(close);
  expect(screen.queryByRole('dialog')).toBeNull();
  answer = () => Promise.reject('Codename: Kaiju did not answer.');
  await user.click(screen.getByRole('button', { name: 'Sources' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Codename: Kaiju did not answer.');
});

test('what the button would play is prepared as soon as it is known, and only that', async () => {
  const prepared: unknown[] = [];
  const user = await open('Severance', {
    title_page: () => ({ ...PAGE, name: 'Severance', seasons: SEASONS }),
    season: ({ season }) => [episode(season, 1), episode(season, 2)],
    prepare: ({ choice }) => void prepared.push((choice as { episode: unknown }).episode),
  });
  await screen.findByRole('button', { name: 'Play S1 E1' });
  await user.click(screen.getByRole('button', { name: /Part 1-2/ }));
  expect(prepared).toEqual([
    { season: 1, number: 1 },
    { season: 1, number: 2 },
  ]);
});

test('a title that cannot be prepared says nothing until Play is pressed', async () => {
  await open('Dune', { title_page: () => PAGE, prepare: () => Promise.reject('Codename: Kaiju did not answer.') });
  await screen.findByText('Sand.');
  expect(screen.queryByRole('alert')).toBeNull();
});
