import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { App } from './App';
import type { Choice, Episode, Title, TitlePage } from './titan';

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
  // jsdom has no modal dialogs. A real window moves the focus into one, and closes it on Escape.
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.open = true;
    this.querySelector('button')?.focus();
    this.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !this.dispatchEvent(new Event('cancel', { cancelable: true }))) return;
      this.open = false;
      this.dispatchEvent(new Event('close'));
    });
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
    saved_left_off: () => null,
    left_off: () => null,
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
      return new Promise((done) => (close = () => done(choice)));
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

test.each([
  ['the core', (choice: unknown) => ({ last: choice, problem: 'mpv is not installed.' })],
  ['the window', () => 'mpv is not installed.'],
])('what stops a play is said beside the button, which works again: from %s', async (_, failure) => {
  const user = await open('Dune', { title_page: () => PAGE, play: ({ choice }) => Promise.reject(failure(choice)) });
  await user.click(await screen.findByRole('button', { name: 'Play' }));
  expect((await screen.findByRole('alert')).textContent).toBe('mpv is not installed.');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Play' }).disabled).toBe(false);
});

test('Play works again even after a failure that says nothing', async () => {
  const user = await open('Dune', { title_page: () => PAGE, play: () => Promise.reject(null) });
  await user.click(await screen.findByRole('button', { name: 'Play' }));
  expect((await screen.findByRole('alert')).textContent).toBe('The video did not play. Try again.');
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
    play: ({ choice, source }) => {
      played.push(source);
      return choice;
    },
  });
  await user.click(await screen.findByRole('button', { name: 'Sources' }));
  await user.click(await screen.findByRole('button', { name: /4K.*Remux/ }));
  expect(played).toEqual([1]);
  expect(screen.queryByRole('dialog')).toBeNull();
  await user.click(await screen.findByRole('button', { name: 'Play' }));
  expect(played).toEqual([1, undefined]);
});

test('Escape closes the sheet and not the page, and Sources opens it again', async () => {
  const user = await open('Dune', { title_page: () => PAGE, sources: () => [] });
  await user.click(await screen.findByRole('button', { name: 'Sources' }));
  expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog', { hidden: true })).toBeNull();
  expect(screen.getByText('Sand.')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Sources' }));
  expect(screen.getByRole('dialog')).toBeTruthy();
});

test('what goes wrong is said in the sheet, and closing it leaves the page', async () => {
  let answer = () => Promise.reject('Codename: Kaiju found nothing to play for this title.');
  const user = await open('Dune', { title_page: () => PAGE, sources: () => answer() });
  await user.click(await screen.findByRole('button', { name: 'Sources' }));
  expect(await screen.findByText(/found nothing to play/)).toBeTruthy();
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByText('Sand.')).toBeTruthy();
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

test('a series opens where the viewer left off, and nothing of its first episode is asked for', async () => {
  const asked: unknown[] = [];
  await open('Severance', {
    title_page: () => ({ ...PAGE, name: 'Severance', seasons: SEASONS }),
    left_off: () => ({ season: 2, number: 2 }),
    season: ({ season }) => {
      asked.push(season);
      return [episode(season, 1), episode(season, 2)];
    },
    place: () => ({ at: 600, of: 4800 }),
    prepare: ({ choice }) => void asked.push((choice as { episode: unknown }).episode),
  });
  expect(await screen.findByRole('button', { name: 'Resume S2 E2 · 1 h 10 min left' })).toBeTruthy();
  expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Season' }).value).toBe('2');
  const row = await screen.findByRole('button', { name: /Part 2-2/ });
  expect(row.getAttribute('aria-pressed')).toBe('true');
  expect(asked).toHaveLength(2);
  expect(asked).toEqual(expect.arrayContaining([2, { season: 2, number: 2 }]));
});

test('a series page seen before is there while it is still looked up where the viewer left off', async () => {
  let answer = (_episode: unknown) => {};
  await open('Severance', {
    ...SEVERANCE,
    saved_title_page: () => ({ ...PAGE, name: 'Severance', seasons: SEASONS }),
    left_off: () => new Promise((done) => (answer = done)),
  });
  expect(await screen.findByText('Sand.')).toBeTruthy();
  expect(getComputedStyle(screen.getByText('Play')).visibility).toBe('hidden');
  expect(screen.queryByRole('region', { name: 'Episodes' })).toBeNull();
  answer(null);
  expect(await screen.findByRole('button', { name: 'Play S1 E1' })).toBeTruthy();
});

test('a title that cannot be prepared says nothing until Play is pressed', async () => {
  await open('Dune', { title_page: () => PAGE, prepare: () => Promise.reject('Codename: Kaiju did not answer.') });
  await screen.findByText('Sand.');
  expect(screen.queryByRole('alert')).toBeNull();
});

const SEVERANCE: Answers = {
  title_page: ({ kind }) => (kind === 'movie' ? PAGE : { ...PAGE, name: 'Severance', seasons: SEASONS }),
  season: ({ season }) => [episode(season, 1), episode(season, 2)],
};
const enabled = (name: string) => !screen.getByRole<HTMLButtonElement>('button', { name }).disabled;

test('every page and episode opened while mpv runs shows it, and is right when mpv closes', async () => {
  let stopped: unknown = null;
  let close = () => {};
  const user = await open('Severance', {
    ...SEVERANCE,
    place: ({ choice }) => ((choice as { kind: string }).kind === 'series' ? stopped : null),
    play: ({ choice }) => new Promise((done) => (close = () => done(choice))),
  });
  await user.click(await screen.findByRole('button', { name: 'Play S1 E1' }));
  await user.click(screen.getByRole('button', { name: /Part 1-2/ }));
  expect(enabled('Something else is playing')).toBe(false);
  expect(enabled('Sources')).toBe(false);
  await user.click(screen.getByRole('button', { name: 'Back' }));
  await user.click(screen.getByRole('button', { name: /Dune/ }));
  expect(enabled('Something else is playing')).toBe(false);
  await user.click(screen.getByRole('button', { name: 'Back' }));
  await user.click(screen.getByRole('button', { name: /Severance/ }));
  await screen.findByRole('button', { name: 'Playing…' });
  expect(enabled('Playing…')).toBe(false);
  expect(enabled('Sources')).toBe(false);
  stopped = { at: 600, of: 4800 };
  close();
  await screen.findByRole('button', { name: 'Resume S1 E1 · 1 h 10 min left' });
  expect(enabled('Sources')).toBe(true);
});

test('the main button has its space before it is known what it plays', async () => {
  await open('Severance', { ...SEVERANCE, season: () => new Promise(() => {}) });
  await screen.findByRole('region', { name: 'Episodes' });
  expect(screen.queryByRole('button', { name: 'Play' })).toBeNull();
  const space = screen.getByText('Play');
  expect(space.className).toBe('main-button');
  expect(getComputedStyle(space).visibility).toBe('hidden');
});

test('a series that went on by itself moves its open page to the episode that was last', async () => {
  let close = (_last: unknown) => {};
  const user = await open('Severance', { ...SEVERANCE, play: () => new Promise((done) => (close = done)) });
  await user.click(await screen.findByRole('button', { name: 'Play S1 E1' }));
  close({ kind: 'series', id: 1, name: 'Severance', episode: { season: 2, number: 2 } });
  expect(await screen.findByRole('button', { name: 'Play S2 E2' })).toBeTruthy();
  expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Season' }).value).toBe('2');
  const row = await screen.findByRole('button', { name: /Part 2-2/ });
  expect(row.getAttribute('aria-pressed')).toBe('true');
});

test('an episode that failed after a series went on is the one that says so', async () => {
  const last = { kind: 'series', id: 1, name: 'Severance', episode: { season: 1, number: 2 } };
  const play = () => Promise.reject({ last, problem: 'The video stopped working.' });
  const user = await open('Severance', { ...SEVERANCE, play });
  await user.click(await screen.findByRole('button', { name: 'Play S1 E1' }));
  expect((await screen.findByRole('alert')).textContent).toBe('The video stopped working.');
  expect(screen.getByRole('button', { name: 'Play S1 E2' })).toBeTruthy();
});

test('a series that went on leaves the page of another title alone', async () => {
  let close = (_last: unknown) => {};
  const user = await open('Severance', { ...SEVERANCE, play: () => new Promise((done) => (close = done)) });
  await user.click(await screen.findByRole('button', { name: 'Play S1 E1' }));
  await user.click(screen.getByRole('button', { name: 'Back' }));
  await user.click(screen.getByRole('button', { name: /Dune/ }));
  close({ kind: 'series', id: 1, name: 'Severance', episode: { season: 2, number: 2 } });
  expect(await screen.findByRole('button', { name: 'Play' })).toBeTruthy();
});

/** Does `act` when the first episode is drawn, before the page has picked it. */
async function asTheFirstEpisodeComes(act: () => void) {
  let arrive: ((episodes: Episode[]) => void) | undefined;
  await open('Severance', {
    ...SEVERANCE,
    season: ({ season }) =>
      season === 1 ? new Promise<Episode[]>((done) => (arrive = done)) : [episode(season, 1), episode(season, 2)],
  });
  const list = await screen.findByRole('region', { name: 'Episodes' });
  const acted = new Promise<void>((done) => {
    new MutationObserver((_, watcher) => {
      watcher.disconnect();
      act();
      done();
    }).observe(list, { childList: true, subtree: true });
  });
  await vi.waitFor(() => expect(arrive).toBeDefined());
  arrive!([episode(1, 1)]);
  await acted;
}

test('going back as the first episode comes does not open the page again', async () => {
  await asTheFirstEpisodeComes(() => screen.getByRole('button', { name: 'Back' }).click());
  await screen.findByRole('searchbox');
  expect(screen.queryByRole('region', { name: 'Episodes' })).toBeNull();
});

test('a season chosen as the first episode comes stays chosen', async () => {
  const seasons = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Season' });
  await asTheFirstEpisodeComes(() => fireEvent.change(seasons(), { target: { value: '2' } }));
  await screen.findByRole('button', { name: 'Play S1 E1' });
  expect(await screen.findByRole('button', { name: /Part 2-1/ })).toBeTruthy();
  expect(seasons().value).toBe('2');
});

/** Opened on what is saved, with TMDB silent until `answer` is called. */
async function openedOnWhatIsSaved() {
  let answer = (_episode: Choice['episode']) => {};
  const user = await open('Severance', {
    ...SEVERANCE,
    saved_title_page: () => ({ ...PAGE, name: 'Severance', seasons: SEASONS }),
    title_page: () => new Promise(() => {}),
    saved_season: ({ season }) => [episode(season, 1), episode(season, 2)],
    season: () => new Promise(() => {}),
    saved_left_off: () => ({ season: 1, number: 2 }),
    left_off: () => new Promise((done) => (answer = done)),
    sources: () => [],
    play: () => new Promise(() => {}),
  });
  await screen.findByRole('button', { name: 'Play S1 E2' });
  expect(screen.getByRole('button', { name: 'Sources' })).toBeTruthy();
  expect(await screen.findByRole('button', { name: /Part 1-2/ })).toBeTruthy();
  const newer = async () => {
    answer({ season: 2, number: 1 });
    // Time for the page to take it.
    await act(() => new Promise((done) => setTimeout(done, 50)));
  };
  return { user, newer };
}
const seasonShown = () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Season' }).value;

test('a series opens on what is saved while TMDB is silent, and a newer answer corrects it', async () => {
  const { newer } = await openedOnWhatIsSaved();
  await newer();
  expect(screen.getByRole('button', { name: 'Play S2 E1' })).toBeTruthy();
  expect(seasonShown()).toBe('2');
});

test.each<[string, (user: UserEvent) => Promise<void>, string, string]>([
  ['an episode', (user) => user.click(screen.getByRole('button', { name: /Part 1-1/ })), 'Play S1 E1', '1'],
  ['a season', async () => void fireEvent.change(screen.getByRole('combobox'), { target: { value: '2' } }), 'Play S1 E2', '2'],
  ['Play', (user) => user.click(screen.getByRole('button', { name: 'Play S1 E2' })), 'Playing…', '1'],
])('a newer answer pulls nothing away from a viewer who chose %s', async (_, choose, button, season) => {
  const { user, newer } = await openedOnWhatIsSaved();
  await choose(user);
  await newer();
  expect(screen.getByRole('button', { name: button })).toBeTruthy();
  expect(seasonShown()).toBe(season);
});

test('a newer answer does not close the Sources of the episode shown', async () => {
  const { user, newer } = await openedOnWhatIsSaved();
  await user.click(screen.getByRole('button', { name: 'Sources' }));
  await newer();
  expect(screen.getByRole('dialog')).toBeTruthy();
});
