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
