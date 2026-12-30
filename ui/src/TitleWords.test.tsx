import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { App } from './App';
import type { Title, TitlePage } from './titan';

const DUNE: Title = { kind: 'movie', id: 1, name: 'Dune', year: '2021', poster: 'http://x/poster.jpg' };
const PAGE: TitlePage = {
  name: 'Dune',
  summary: 'Sand.',
  facts: [],
  backdrop: null,
  logo: 'http://x/logo.png',
  seasons: [],
};

beforeEach(() => {
  window.scrollTo = vi.fn() as typeof window.scrollTo;
});
afterEach(() => {
  cleanup();
  clearMocks();
});

/** The whole app, with Dune found. */
async function find() {
  const answers: Record<string, unknown> = {
    setup_state: { ready: true, kaijuHost: 'house', problem: null },
    search: [DUNE],
    title_page: PAGE,
  };
  mockIPC((command) => answers[command] ?? null);
  render(<App />);
  const user = userEvent.setup();
  await user.type(await screen.findByRole('searchbox'), 'dune');
  return { user, card: await screen.findByRole('button', { name: /Dune/ }) };
}

test('a poster or a logo that does not load leaves the name to be read', async () => {
  const { user, card } = await find();
  fireEvent.error(card.querySelector('.poster img')!);
  expect(card.querySelector('.poster')!.textContent).toBe('Dune');
  await user.click(card);
  fireEvent.error(await screen.findByRole('img', { name: 'Dune' }));
  expect(screen.getByRole('heading').textContent).toBe('Dune');
});

test('the summary opens and closes', async () => {
  const { user, card } = await find();
  await user.click(card);
  const summary = await screen.findByRole('button', { name: 'Sand.' });
  const isShort = () => [summary.classList.contains('short'), summary.getAttribute('aria-expanded')];
  expect(isShort()).toEqual([true, 'false']);
  await user.click(summary);
  expect(isShort()).toEqual([false, 'true']);
  await user.click(summary);
  expect(isShort()).toEqual([true, 'false']);
});
