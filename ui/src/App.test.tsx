import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import { App } from './App';
import type { SetupInput, SetupProblems, SetupState } from './titan';

const NEW: SetupState = { ready: false, kaijuHost: null, problem: null };
const READY: SetupState = { ready: true, kaijuHost: 'house:1337', problem: null };

afterEach(() => {
  cleanup();
  clearMocks();
});

function start(state: SetupState, save?: (input: SetupInput) => Promise<SetupState>) {
  mockIPC((command, args) => {
    if (command === 'setup_state') return state;
    if (command === 'save_setup') return save!((args as unknown as { input: SetupInput }).input);
    throw new Error(`not expected: ${command}`);
  });
  render(<App />);
}

test('a first start goes from setup to search', async () => {
  const user = userEvent.setup();
  const saved: SetupInput[] = [];
  start(NEW, async (input) => {
    saved.push(input);
    return READY;
  });
  await user.type(await screen.findByLabelText('Install link'), 'http://house/x');
  await user.type(screen.getByLabelText('TMDB key'), 'abc');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(await screen.findByRole('searchbox')).toBe(document.activeElement);
  expect(saved).toEqual([{ installLink: 'http://house/x', tmdbKey: 'abc' }]);
});

test('a problem stands beside its field and what was typed stays', async () => {
  const user = userEvent.setup();
  const problems: SetupProblems = { installLink: null, tmdbKey: 'TMDB does not accept this key.', other: null };
  start(NEW, () => Promise.reject(problems));
  const key = await screen.findByLabelText<HTMLInputElement>('TMDB key');
  await user.type(key, 'abc');
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect((await screen.findByRole('alert')).textContent).toBe(problems.tmdbKey);
  expect(key.getAttribute('aria-invalid')).toBe('true');
  expect(screen.getByLabelText('Install link').getAttribute('aria-invalid')).toBe('false');
  expect(key.value).toBe('abc');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(false);
});

test('settings that could not be read say so', async () => {
  start({ ...NEW, problem: "Your saved settings can't be read." });
  expect((await screen.findByRole('alert')).textContent).toContain("can't be read");
});

test('Settings opens with the secrets hidden, and Back leaves it', async () => {
  const user = userEvent.setup();
  start(READY);
  await user.click(await screen.findByRole('button', { name: 'Settings' }));
  const key = screen.getByLabelText<HTMLInputElement>('TMDB key');
  expect([key.value, key.type]).toEqual(['', 'password']);
  expect(screen.getByText(/from house:1337/)).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Back' }));
  expect(screen.getByRole('searchbox')).toBeTruthy();
});

test('a first start has no way past setup', async () => {
  start(NEW);
  await screen.findByLabelText('Install link');
  expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
  expect(screen.queryByRole('searchbox')).toBeNull();
});

test('an unexpected save error shows a plain alert without marking fields invalid', async () => {
  const user = userEvent.setup();
  start(NEW, () => Promise.reject(new Error('unexpected failure')));
  await user.click(await screen.findByRole('button', { name: 'Save' }));
  expect((await screen.findByRole('alert')).textContent).toContain('could not be saved');
  expect(screen.getByLabelText('Install link').getAttribute('aria-invalid')).toBe('false');
  expect(screen.getByLabelText('TMDB key').getAttribute('aria-invalid')).toBe('false');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save' }).disabled).toBe(false);
});

test('a startup read failure still shows setup with a message', async () => {
  mockIPC((command) => {
    if (command === 'setup_state') return Promise.reject('startup failed');
    throw new Error(`not expected: ${command}`);
  });
  render(<App />);
  expect((await screen.findByRole('alert')).textContent).toContain("can't be read");
  expect(screen.getByLabelText('Install link')).toBeTruthy();
});

test('leaving Settings while checking ignores the old save when Settings is reopened', async () => {
  const user = userEvent.setup();
  let finishFirst!: (state: SetupState) => void;
  start(
    READY,
    () =>
      new Promise<SetupState>((resolve) => {
        finishFirst = resolve;
      }),
  );
  await user.click(await screen.findByRole('button', { name: 'Settings' }));
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Checking…' }).disabled).toBe(true);

  await user.click(screen.getByRole('button', { name: 'Back' }));
  expect(screen.getByRole('searchbox')).toBeTruthy();

  await user.click(screen.getByRole('button', { name: 'Settings' }));
  expect(screen.getByRole('heading', { name: 'Settings' })).toBeTruthy();

  finishFirst({ ...READY, kaijuHost: 'other:1337' });
  await Promise.resolve();
  await Promise.resolve();

  expect(screen.getByRole('heading', { name: 'Settings' })).toBeTruthy();
  expect(screen.queryByRole('searchbox')).toBeNull();
});
