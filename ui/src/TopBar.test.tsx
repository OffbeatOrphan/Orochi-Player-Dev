import { clearMocks, mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test } from 'vitest';
import allowed from '../../src-tauri/capabilities/main.json';
import { TopBar } from './TopBar';

afterEach(() => {
  cleanup();
  clearMocks();
});

test.each([
  ['Minimize', 'minimize'],
  ['Maximize', 'toggle_maximize'],
  ['Close', 'close'],
])('%s does so to the window, which allows it', async (label, command) => {
  const asked: string[] = [];
  mockWindows('main');
  mockIPC((name) => void asked.push(name));
  render(<TopBar />);
  await userEvent.click(screen.getByRole('button', { name: label }));
  expect(asked).toEqual([`plugin:window|${command}`]);
  expect(allowed.permissions).toContain(`core:window:allow-${command.replace('_', '-')}`);
});
