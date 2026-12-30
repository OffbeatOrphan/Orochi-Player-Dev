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

/** Connects to where titles come from, so the first search is quicker. */
export const warmUp = () => invoke<void>('warm_up');

/** What this search found last time, there at once. */
export const savedSearch = (words: string) => invoke<Title[] | null>('saved_search', { words });

/** Rejects with a message for the viewer. */
export const search = (words: string) => invoke<Title[]>('search', { words });

export interface Season {
  number: number;
  name: string;
}

export interface TitlePage {
  name: string;
  summary: string;
  facts: string[];
  backdrop: string | null;
  logo: string | null;
  seasons: Season[];
}

export interface Episode {
  season: number;
  number: number;
  name: string;
  summary: string;
  length: string | null;
  still: string | null;
}

export const savedTitlePage = ({ kind, id }: Title) => invoke<TitlePage | null>('saved_title_page', { kind, id });
export const titlePage = ({ kind, id }: Title) => invoke<TitlePage>('title_page', { kind, id });
export const savedSeason = (id: number, season: number) => invoke<Episode[] | null>('saved_season', { id, season });
export const season = (id: number, season: number) => invoke<Episode[]>('season', { id, season });

export interface Choice {
  kind: Title['kind'];
  id: number;
  name: string;
  episode: { season: number; number: number } | null;
}

/** Both in seconds. */
export interface Place {
  at: number;
  of: number;
}

/** Where the viewer stopped, or nothing when it starts at the beginning. */
export const place = (choice: Choice) => invoke<Place | null>('place', { choice });

/** The episode a series opens on, or nothing when none was ever started. */
export const leftOff = (id: number) => invoke<Choice['episode']>('left_off', { id });

/** Lets Codename: Kaiju start looking for a copy that plays before Play is pressed. */
export const prepare = (choice: Choice) => invoke<void>('prepare', { choice });

export const sameChoice = (a: Choice, b: Choice) =>
  a.kind === b.kind &&
  a.id === b.id &&
  a.episode?.season === b.episode?.season &&
  a.episode?.number === b.episode?.number;

/** What went wrong, and with which title or episode: a series may have gone on since Play was pressed. */
export interface PlayProblem {
  last: Choice;
  problem: string;
}

/**
 * Answers when `mpv` has closed, with what was playing last: a series goes on by itself. No answer means `choice`.
 * Rejects with a `PlayProblem`.
 */
export const play = (choice: Choice, source?: number) => invoke<Choice | null>('play', { choice, source });

export interface Source {
  name: string;
  details: string;
}

/** Everything there is to play, best first. Play one by its number in this list. */
export const sources = (choice: Choice) => invoke<Source[]>('sources', { choice });
