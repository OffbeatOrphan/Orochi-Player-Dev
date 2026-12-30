import { invoke } from '@tauri-apps/api/core';

export interface SetupState {
  ready: boolean;
  kaijuHost: string | null;
  problem: string | null;
}

export interface SetupInput {
  installLink: string;
  tmdbKey: string;
}

export interface SetupProblems {
  installLink: string | null;
  tmdbKey: string | null;
  other: string | null;
}

export const setupState = () => invoke<SetupState>('setup_state');

/** Rejects with `SetupProblems` when the link or the key does not work. */
export const saveSetup = (input: SetupInput) => invoke<SetupState>('save_setup', { input });

export interface Title {
  kind: 'movie' | 'series';
  id: number;
  name: string;
  year: string | null;
  poster: string | null;
}

/** What this search found last time, there at once. */
export const savedSearch = (words: string) => invoke<Title[] | null>('saved_search', { words });

/** Rejects with a message for the viewer. */
export const search = (words: string) => invoke<Title[]>('search', { words });
