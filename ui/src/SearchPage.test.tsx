import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { App } from './App';
import type { Title } from './titan';

const title = (id: number, name: string, poster: string | null = null): Title => ({ kind: 'movie', id, name, year: '2021', poster });

afterEach(() => {
  cleanup();
  clearMocks();
});

interface World {
  saved?: Record<string, Title[]>;
  search: (words: string) => Promise<Title[]>;
}

/** The whole app, set up, with these answers. */
async function start({ saved = {}, search }: World) {
  const asked: string[] = [];
  mockIPC((command, args) => {
    const { words } = (args ?? {}) as { words: string };
    if (command === 'setup_state') return { ready: true, kaijuHost: 'house', problem: null };
    if (command === 'warm_up') return null;
    if (command === 'saved_search') return saved[words] ?? null;
    if (command === 'search') {
      asked.push(words);
      return search(words);
    }
    throw new Error(`not expected: ${command}`);
  });
  render(<App />);
  return { asked, user: userEvent.setup(), box: await screen.findByRole('searchbox') };
}

const later = <T,>(value: T, ms: number) => new Promise<T>((done) => setTimeout(() => done(value), ms));
const card = (name: string) => screen.findByRole('button', { name: new RegExp(name) });

test('typing searches once, when it rests', async () => {
  const { asked, user, box } = await start({ search: async () => [title(1, 'Dune', 'http://x/p.jpg')] });
  await user.type(box, 'dune ');
  const found = await card('Dune');
  expect(found.textContent).toContain('2021');
  expect(found.querySelector('img')!.getAttribute('src')).toBe('http://x/p.jpg');
  expect(asked).toEqual(['dune']);
});

test('a late answer to an older search never replaces a newer one', async () => {
  const { user, box } = await start({
    search: (words) => (words === 'du' ? later([title(1, 'Old')], 500) : Promise.resolve([title(2, 'New')])),
  });
  await user.type(box, 'du');
  await later(null, 300);
  await user.type(box, 'ne');
  await card('New');
  await later(null, 400);
  expect(screen.queryByRole('button', { name: /Old/ })).toBeNull();
  await card('New');
});

test('saved results are there before the fresh ones, and stay when those fail', async () => {
  let fail = () => {};
  const { asked, user, box } = await start({
    saved: { dune: [title(1, 'Saved Dune')] },
    search: () => new Promise((_, refuse) => (fail = () => refuse('TMDB did not answer.'))),
  });
  await user.type(box, 'dune');
  await vi.waitFor(() => expect(asked).toEqual(['dune']));
  await card('Saved Dune');
  fail();
  await later(null, 50);
  await card('Saved Dune');
  expect(screen.queryByRole('alert')).toBeNull();
});

test('no results and a failed search are said in words', async () => {
  const { user, box } = await start({
    search: (words) => (words === 'zzz' ? Promise.resolve([]) : Promise.reject('TMDB did not answer.')),
  });
  await user.type(box, 'zzz');
  expect((await screen.findByRole('status')).textContent).toContain('zzz');
  await user.type(box, 'z');
  expect((await screen.findByRole('alert')).textContent).toBe('TMDB did not answer.');
});

test('the arrow keys walk from the box through the results and back', async () => {
  const { user, box } = await start({ search: async () => [title(1, 'One'), title(2, 'Two')] });
  await user.type(box, 'x');
  const one = await card('One');
  await user.keyboard('{ArrowDown}');
  expect(document.activeElement).toBe(one);
  await user.keyboard('{ArrowRight}');
  expect(document.activeElement).toBe(await card('Two'));
  await user.keyboard('{ArrowLeft}{ArrowLeft}');
  expect(document.activeElement).toBe(box);
});

test('what was found stays until the next answer is there, and goes when the box is emptied', async () => {
  const { user, box } = await start({
    search: (words) => later([title(words.length, words === 'du' ? 'First' : 'Second')], words === 'du' ? 0 : 300),
  });
  await user.type(box, 'du');
  await card('First');
  await user.type(box, 'n');
  await later(null, 200);
  expect(screen.queryByRole('button', { name: /First/ })).toBeTruthy();
  await card('Second');
  expect(screen.queryByRole('button', { name: /First/ })).toBeNull();
  await user.clear(box);
  expect(screen.queryByRole('button', { name: /Second/ })).toBeNull();
});
