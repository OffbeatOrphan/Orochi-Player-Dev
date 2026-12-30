import { invoke as ask } from '@tauri-apps/api/core';

/**
 * Every command of the core: what it is given, what it answers, and what comes when it fails. `npm test` checks this
 * against the core's own answers in `calls.test-d.ts`, which `npm run calls` writes.
 */
export interface Commands {
  setup_state: { given: Nothing; answers: SetupState; fails: never };
  save_setup: { given: { input: SetupInput }; answers: SetupState; fails: SetupProblems };
  warm_up: { given: Nothing; answers: null; fails: never };
  saved_search: { given: { words: string }; answers: Title[] | null; fails: never };
  search: { given: { words: string }; answers: Title[]; fails: string };
  saved_title_page: { given: Pick<Title, 'kind' | 'id'>; answers: TitlePage | null; fails: never };
  title_page: { given: Pick<Title, 'kind' | 'id'>; answers: TitlePage; fails: string };
  saved_season: { given: { id: number; season: number }; answers: Episode[] | null; fails: never };
  season: { given: { id: number; season: number }; answers: Episode[]; fails: string };
  place: { given: { choice: Choice }; answers: Place | null; fails: never };
  saved_left_off: { given: { id: number }; answers: Choice['episode']; fails: never };
  left_off: { given: { id: number }; answers: Choice['episode']; fails: never };
  prepare: { given: { choice: Choice }; answers: null; fails: string };
  sources: { given: { choice: Choice }; answers: Source[]; fails: string };
  play: { given: { choice: Choice; source?: number }; answers: Choice; fails: PlayProblem };
}

/** One real call, as `calls.test-d.ts` holds them. */
export type Call<Name extends keyof Commands> =
  | { given: Commands[Name]['given']; answers: Commands[Name]['answers'] }
  | { given: Commands[Name]['given']; fails: Commands[Name]['fails'] };

type Nothing = Record<string, never>;

const invoke = <Name extends keyof Commands>(name: Name, given: Commands[Name]['given']) =>
  ask<Commands[Name]['answers']>(name, given);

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

export const setupState = () => invoke('setup_state', {});

/** Rejects with `SetupProblems` when the link or the key does not work. */
export const saveSetup = (input: SetupInput) => invoke('save_setup', { input });

export interface Title {
  kind: 'movie' | 'series';
  id: number;
  name: string;
  year: string | null;
  poster: string | null;
}

/** Connects to where titles come from, so the first search is quicker. */
export const warmUp = () => invoke('warm_up', {});

/** What this search found last time, there at once. */
export const savedSearch = (words: string) => invoke('saved_search', { words });

/** Rejects with a message for the viewer. */
export const search = (words: string) => invoke('search', { words });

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
  /** Only the core uses it. */
  imdb?: string | null;
}

export interface Episode {
  season: number;
  number: number;
  name: string;
  summary: string;
  length: string | null;
  still: string | null;
}

export const savedTitlePage = ({ kind, id }: Title) => invoke('saved_title_page', { kind, id });
export const titlePage = ({ kind, id }: Title) => invoke('title_page', { kind, id });
export const savedSeason = (id: number, season: number) => invoke('saved_season', { id, season });
export const season = (id: number, season: number) => invoke('season', { id, season });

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
export const place = (choice: Choice) => invoke('place', { choice });

/** The episode a series opens on, or nothing when none was ever started. */
export const savedLeftOff = (id: number) => invoke('saved_left_off', { id });

/** The same, when TMDB may know of a newer episode. */
export const leftOff = (id: number) => invoke('left_off', { id });

/** Lets Codename: Kaiju start looking for a copy that plays before Play is pressed. */
export const prepare = (choice: Choice) => invoke('prepare', { choice });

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
 * Answers when `mpv` has closed, with what was playing last: a series goes on by itself.
 * Rejects with a `PlayProblem`.
 */
export const play = (choice: Choice, source?: number) => invoke('play', { choice, source });

export interface Source {
  name: string;
  details: string;
}

/** Everything there is to play, best first. Play one by its number in this list. */
export const sources = (choice: Choice) => invoke('sources', { choice });
