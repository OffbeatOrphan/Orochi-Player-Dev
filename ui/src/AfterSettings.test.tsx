import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { App } from './App';
import type { Title } from './titan';

const SERIES: Title = { kind: 'series', id: 1, name: 'Severance', year: '2022', poster: null };
const PAGE = {
  name: 'Severance',
  summary: 'Work.',
  facts: [],
  backdrop: null,
  logo: null,
  seasons: [1, 2].map((number) => ({ number, name: `Season ${number}` })),
};
const REFUSED = 'TMDB does not accept this key.';

beforeEach(() => {
  window.scrollTo = vi.fn() as typeof window.scrollTo;
});
afterEach(() => {
  cleanup();
  clearMocks();
});

/** The whole app, set up. `refused` names the commands that fail until new settings are saved. */
async function start(refused: string[], save: () => Promise<void> = async () => {}) {
  const asked: string[] = [];
  let failing = refused;
  const answers: Record<string, (args: { season: number }) => unknown> = {
    warm_up: () => null,
    saved_search: () => null,
    search: () => [SERIES],
    saved_title_page: () => null,
    title_page: () => PAGE,
    saved_season: () => null,
    season: ({ season }) =>
      [1, 2].map((number) => ({ season, number, name: `Part ${season}-${number}`, summary: '', length: null, still: null })),
    place: () => null,
    prepare: () => null,
    saved_left_off: () => null,
    left_off: () => null,
  };
  mockIPC(async (command, args) => {
    if (command === 'setup_state') return { ready: true, kaijuHost: 'house', problem: null };
    if (command === 'save_setup') {
      await save();
      failing = [];
      return { ready: true, kaijuHost: 'other', problem: null };
    }
    asked.push(command);
    if (failing.includes(command)) throw REFUSED;
    return answers[command](args as { season: number });
  });
  render(<App />);
  const user = userEvent.setup();
  await user.type(await screen.findByRole('searchbox'), 'sev');
  return { asked, user };
}

const press = (name: string | RegExp) => screen.findByRole('button', { name }).then((button) => button.click());
const rest = () => new Promise((done) => setTimeout(done, 200));

test('after new settings are saved, a search that failed is made again with the same words', async () => {
  await start(['search']);
  expect((await screen.findByRole('alert')).textContent).toBe(REFUSED);
  await press('Settings');
  await press('Save');
  await screen.findByRole('button', { name: /Severance/ });
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByRole<HTMLInputElement>('searchbox').value).toBe('sev');
});

test('after new settings are saved, a title page that failed is asked for again', async () => {
  await start(['title_page']);
  await press(/Severance/);
  expect((await screen.findByRole('alert')).textContent).toBe(REFUSED);
  await press('Settings');
  await press('Save');
  await screen.findByRole('button', { name: 'Play S1 E1' });
  expect(screen.queryByRole('alert')).toBeNull();
});

test('after new settings are saved, the picked episode stays, is prepared again and loses its old problem', async () => {
  const { asked, user } = await start(['play']);
  await press(/Severance/);
  await user.selectOptions(await screen.findByRole('combobox', { name: 'Season' }), 'Season 2');
  await press(/Part 2-2/);
  await press('Play S2 E2');
  expect((await screen.findByRole('alert')).textContent).toBe(REFUSED);
  await press('Settings');
  asked.length = 0;
  await press('Save');
  await vi.waitFor(() => expect(asked.filter((command) => command === 'prepare')).toHaveLength(1));
  await rest();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByRole('button', { name: 'Play S2 E2' })).toBeTruthy();
  expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Season' }).value).toBe('2');
});

test('leaving the settings without saving asks nothing again', async () => {
  const { asked } = await start([]);
  await press(/Severance/);
  await screen.findByRole('button', { name: 'Play S1 E1' });
  await press('Settings');
  await rest();
  asked.length = 0;
  await press('Back');
  await screen.findByRole('button', { name: 'Play S1 E1' });
  await rest();
  expect(asked).toEqual([]);
});

test('a save that ends after the settings were left counts too', async () => {
  let finish = () => {};
  await start(['search'], () => new Promise((done) => (finish = done)));
  await screen.findByRole('alert');
  await press('Settings');
  await press('Save');
  await press('Back');
  expect(screen.getByRole('alert').textContent).toBe(REFUSED);
  finish();
  await screen.findByRole('button', { name: /Severance/ });
  expect(screen.queryByRole('alert')).toBeNull();
});
