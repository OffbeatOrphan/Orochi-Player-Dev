// The one state file. It holds the install link, which is a key: only its owner can read it, and it is never logged.
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

import type { Clock } from './clock.ts';
import type { LockInState } from './lockin.ts';
import type { PlaybackState } from './playback.ts';
import type { RemoteState } from './remote.ts';
import type { Repeated } from './repeat.ts';
import { dropOld } from './schedule.ts';
import type { Block, EpisodeNumber } from './schedule.ts';
import type { Show } from './titles.ts';

export interface Settings {
  subtitlesOn: boolean;
  /** How long before the end of an episode the TV asks for the next one. */
  prepareMs: number;
  /** How long before it starts the TV loads its beginning. */
  prewarmMs: number;
  /** The break between two episodes, with the Up Next card. */
  upNextMs: number;
  /** How long the greeting stays when the TV is turned on. */
  welcomeMs: number;
  /** How long the TV waits for a video that stands still. */
  stallMs: number;
  /** When the TV asks again while the Hub is away or nothing is scheduled. */
  retryMs: number;
  /** When the TV asks again while an episode is being prepared. */
  preparingMs: number;
  heartbeatMs: number;
  /** The TV is asleep once it missed more heartbeats than this. */
  missedBeats: number;
  /** One episode's whole hunt for a copy that plays. */
  huntMs: number;
  /** One answer of the Hub: a list, and a step of the way to a video. */
  listMs: number;
  stepMs: number;
  /** Whether it is there at all. Shorter than the TV waits for an answer of ours. */
  aliveMs: number;
  /** The longest a video that is ready is held up by the search for its subtitle. */
  subtitleMs: number;
  /** How long an episode that is ready waits for the TV to start it. Longer than `prepareMs` and `upNextMs` together. */
  unstartedMs: number;
  /** The rest after 3 Fails in a row. */
  restMs: number;
  /** Lock In: the rest after a check. It is twice as long after one that found nothing or could not tell. */
  checkPauseMs: number;
  /** The longest a check waits for the Survey, or follows Pulse Hunt. At its end it cannot tell. */
  checkHuntMs: number;
}

export interface State {
  settings: Settings;
  hub: { link: string | null };
  /** By IMDb number, as are the pointers. */
  shows: Record<string, Show>;
  /** The episode each show goes on with. A show without one starts with its first. */
  pointers: Record<string, EpisodeNumber>;
  blocks: Block[];
  /** "Repeat every week", `null` while it is off. */
  repeat: Repeated | null;
  /** Shows by IMDb number, the one that was last put on the schedule first. */
  recentShows: string[];
  lockIn: LockInState;
  /** The shows that play when the schedule cannot, by IMDb number, the one whose turn is next first. */
  safetyNet: string[];
  words: Words;
  plan: Plan;
  playback: PlaybackState;

  remote: RemoteState;
}

/** What "Build my week" was made with the last time. Days count from Monday, which is 0. */
export interface Plan {
  shows: { id: string; isFavorite: boolean; mustWatch: { start: string; days: number[] } | null }[];
  from: string;
  to: string;
  peakFrom: string;
  peakTo: string;
  /** How many episodes of a show follow each other, 1 to 3. */
  inARow: number;
}

/** What the TV's cards say, as it was typed on the page. */
export interface Words {
  morning: string;
  afternoon: string;
  evening: string;
  /** Under every card. Empty for none. */
  signature: string;
}

const SECOND = 1000;
const MINUTE = 60 * SECOND;

const FRESH: State = {
  settings: {
    subtitlesOn: true,
    prepareMs: 4 * MINUTE,
    prewarmMs: 20 * SECOND,
    upNextMs: 3 * MINUTE,
    welcomeMs: MINUTE,
    stallMs: 20 * SECOND,
    retryMs: 15 * SECOND,
    preparingMs: 2 * SECOND,
    heartbeatMs: 5 * SECOND,
    missedBeats: 3,
    huntMs: 3 * MINUTE,
    listMs: 2 * MINUTE,
    stepMs: 90 * SECOND,
    aliveMs: 5 * SECOND,
    subtitleMs: 3 * SECOND,
    unstartedMs: 15 * MINUTE,
    restMs: 10 * MINUTE,
    checkPauseMs: 5 * SECOND,
    checkHuntMs: 60 * SECOND,
  },
  hub: { link: null },
  shows: {},
  pointers: {},
  blocks: [],
  repeat: null,
  recentShows: [],
  lockIn: { asked: [], checks: {}, looks: {} },
  safetyNet: [],
  words: { morning: 'Good morning!', afternoon: 'Good afternoon!', evening: 'Good evening!', signature: '' },
  plan: { shows: [], from: '08:00', to: '22:00', peakFrom: '17:00', peakTo: '21:00', inARow: 1 },
  playback: { plays: [], rows: [], given: null, wokeOn: null, owed: null, shown: [], late: null, silent: null, problems: [] },
  remote: { onSince: null, seenAt: null, presses: {} },
};

export class Store {
  readonly #folder: string;
  readonly #file: string;
  readonly #clock: Clock;
  #state: State;

  constructor(folder: string, clock: Clock) {
    this.#clock = clock;
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    chmodSync(folder, 0o700);
    this.#folder = folder;
    this.#file = join(folder, 'state.json');
    this.#state = read(this.#file);
    if (existsSync(this.#file)) chmodSync(this.#file, 0o600);
  }

  /** The state as it is now. Change it only through `change` and `note`: what was read before stays as it was. */
  get state(): Readonly<State> {
    return this.#state;
  }

  /** For what somebody asked for: when it cannot be written, nothing changes and it throws. */
  change<T>(edit: (state: State) => T): T {
    const [next, result] = this.#edited(edit);
    this.#write(next);
    this.#state = next;
    return result;
  }

  /** For what happened: it counts even when it cannot be written, so that a full disk does not stop the TV. */
  note<T>(edit: (state: State) => T): T {
    const [next, result] = this.#edited(edit);
    this.#state = next;
    try {
      this.#write(next);
    } catch (error) {
      console.error(`The state could not be written: ${(error as NodeJS.ErrnoException).code}`);
    }
    return result;
  }

  #edited<T>(edit: (state: State) => T): [State, T] {
    const next = structuredClone(this.#state);
    const result = edit(next);
    dropOld(next, this.#clock.now());
    return [next, result];
  }

  #write(state: State): void {
    const half = `${this.#file}.new`;
    const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | (constants.O_NOFOLLOW ?? 0);
    const file = openSync(half, flags, 0o600);
    try {
      fchmodSync(file, 0o600);
      writeFileSync(file, JSON.stringify(state, null, 1));
      fsyncSync(file);
    } catch (error) {
      try {
        unlinkSync(half);
      } catch {
        // Best-effort cleanup of half-written file.
      }
      throw error;
    } finally {
      closeSync(file);
    }
    renameSync(half, this.#file);
    try {
      const dir = openSync(this.#folder, constants.O_RDONLY);
      try {
        fsyncSync(dir);
      } finally {
        closeSync(dir);
      }
    } catch {
      // Some filesystems do not support fsync on directories.
    }
  }
}

/** A part or a setting that an older file does not have yet comes from `FRESH`. A file that cannot be read stops the start. */
function read(file: string): State {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return structuredClone(FRESH);
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${file} is damaged. Put a good copy in its place, or move it away to start anew.`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${file} is damaged. Put a good copy in its place, or move it away to start anew.`);
  }
  // An older file has two fallback shows, each for a case of its own, instead of the safety net.
  const { comfort, ...saved } = parsed as Partial<State> & { comfort?: Record<'overnight' | 'backup', string | null> };
  for (const play of saved.playback?.plays ?? []) if (/^(overnight|backup)$/.test(play.why)) play.why = 'safety-net';
  // An older file has 30 minutes for each show whose length nobody knew. Those are asked for anew.
  for (const show of Object.values(saved.shows ?? {})) {
    if (show.played === undefined && show.minutes === 30) show.fetchedAt = 0;
    show.played ??= null;
    show.skipped ??= [];
    show.seen ??= {};
  }
  return structuredClone({
    ...FRESH,
    ...saved,
    settings: { ...FRESH.settings, ...saved.settings },
    lockIn: { ...FRESH.lockIn, ...saved.lockIn },
    playback: { ...FRESH.playback, ...saved.playback },
    remote: { ...FRESH.remote, ...saved.remote },
    words: { ...FRESH.words, ...saved.words },
    plan: { ...FRESH.plan, ...saved.plan },
    safetyNet: saved.safetyNet ?? [...new Set([comfort?.overnight, comfort?.backup])].filter((id) => typeof id === 'string'),
  });
}
