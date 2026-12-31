// What every test starts with: the real server on a free port, a stand-in Hub, stand-ins of the sites with the shows
// and the subtitles, a clock the test sets, and a state folder of its own.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';

import { start } from '../../src/app.ts';
import type { App } from '../../src/app.ts';
import type { Settings, State } from '../../src/store.ts';
import { StandInHub } from './hub.ts';
import { StandInSubtitles } from './subtitles.ts';
import { StandInTitles } from './titles.ts';

// Block times are local times, so the tests have one place on earth, whatever the computer is set to.
process.env.TZ = 'America/Chicago';

export const LAMPS = { id: 'tt0000001', name: 'The Lamp Makers', year: '1974', seasons: [3, 2] };
export const FERRY = { id: 'tt0000002', name: 'Ferry Lane', year: '1988', seasons: [4] };
export const HARBOR = { id: 'tt0000003', name: 'Harbor Nights', year: '1981', seasons: [9] };
export const GARDEN = { id: 'tt0000004', name: 'Garden Hour', year: '1969', seasons: [9] };

/** An answer as a test reads it. */
export type Json = any;
export interface Answer {
  status: number;
  body: Json;
}

export class Home {
  readonly hub = new StandInHub();
  readonly titles = new StandInTitles();
  readonly subtitles = new StandInSubtitles();
  readonly folder = mkdtempSync(join(tmpdir(), 'gramtv-test-'));
  #now = 0;
  #app: App | null = null;

  /** Sets the clock, as `2026-03-02 09:00` on the clock on the wall. */
  at(when: string): void {
    this.#now = new Date(when.replace(' ', 'T')).getTime();
  }

  later(minutes: number): void {
    this.#now += minutes * 60_000;
  }

  get url(): string {
    return this.#app!.url;
  }

  async startServer(): Promise<void> {
    this.#app = await start({
      folder: this.folder,
      port: 0,
      host: '127.0.0.1',
      titlesUrl: this.titles.url,
      subtitlesUrl: this.subtitles.url,
      clock: { now: () => this.#now },
    });
  }

  async stopServer(): Promise<void> {
    await this.#app?.stop();
    this.#app = null;
  }

  async restartServer(): Promise<void> {
    await this.stopServer();
    await this.startServer();
  }

  /** Changes the state file while the server is off, for what the page has no button for yet. */
  edit(change: (state: State) => void): void {
    assert.equal(this.#app, null);
    const file = join(this.folder, 'state.json');
    const state = JSON.parse(readFileSync(file, 'utf8')) as State;
    change(state);
    writeFileSync(file, JSON.stringify(state));
  }

  async get(path: string): Promise<Answer> {
    const answer = await fetch(this.url + path);
    return { status: answer.status, body: await answer.json() };
  }

  async post(path: string, body: unknown): Promise<Answer> {
    const answer = await fetch(this.url + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: answer.status, body: await answer.json() };
  }

  /** The Hub is set up, as by the page. */
  async connect(): Promise<void> {
    assert.equal((await this.post('/api/hub-link', { link: this.hub.link })).status, 200);
  }

  /** Puts a show on the schedule, as by the page, and gives the block. `times` is `09:00-10:00`. */
  async block(show: { id: string }, date: string, times: string, more: object = {}): Promise<Json> {
    const [start, end] = times.split('-');
    const answer = await this.post('/api/blocks', { showId: show.id, date, start, end, ...more });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    return answer.body.block;
  }

  /** Chooses the two fallback shows, as by the page. */
  async comfort(shows: { overnight?: { id: string } | null; backup?: { id: string } | null }): Promise<void> {
    for (const [which, show] of Object.entries(shows)) {
      const answer = await this.post('/api/comfort', { which, showId: show?.id ?? null });
      assert.equal(answer.status, 200, JSON.stringify(answer.body));
    }
  }

  /** One question of the TV. */
  async next(after: string | null = null, wake = false, inMs = 0): Promise<Json> {
    const answer = await this.post('/api/tv/next', { after, wake, inMs });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    return answer.body;
  }

  /** Asks like the TV, again and again, until the state is another one than `preparing`. */
  async settled(after: string | null = null, wake = false, inMs = 0): Promise<Json> {
    return until(async () => {
      const answer = await this.next(after, wake, inMs);
      return answer.state !== 'preparing' && answer;
    });
  }

  /** Asks like the TV until there is something to play, and gives it. */
  async play(after: string | null = null, wake = false, inMs = 0): Promise<Json> {
    return until(async () => {
      const answer = await this.next(after, wake, inMs);
      return answer.state === 'ready' && answer.play;
    });
  }

  /** One heartbeat of the TV, which plays `playId` or does what `more` says. Gives the commands. */
  async beat(playId: string | null, more: object = {}): Promise<Json> {
    const usual = { playId, state: playId ? 'playing' : 'waiting', positionMs: 0, durationMs: 0, error: null, version: '1' };
    const answer = await this.post('/api/tv/heartbeat', { ...usual, ...more });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    return answer.body.commands;
  }

  /** What the Now Playing bar gets. */
  async now(): Promise<Json> {
    const answer = await this.get('/api/now');
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    return answer.body;
  }

  async event(playId: string, event: 'started' | 'ended' | 'failed', more: object = {}): Promise<void> {
    const answer = await this.post('/api/tv/event', { playId, event, positionMs: 0, durationMs: 0, ...more });
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
  }

  /** Plays the next episode from beginning to end, like the TV, and gives it. */
  async watch(after: string | null = null, wake = false): Promise<Json> {
    const play = await this.play(after, wake);
    await this.event(play.playId, 'started');
    await this.event(play.playId, 'ended');
    return play;
  }
}

/** Looks again and again until there is something, for 10 seconds at most unless a test gives it longer. */
export async function until<T>(look: () => T | Promise<T>, seconds = 10): Promise<Exclude<T, false | null | undefined>> {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; ) {
    const found = await look();
    if (found) return found as Exclude<T, false | null | undefined>;
    await new Promise((done) => setTimeout(done, 10));
  }
  throw new Error(`It did not happen within ${seconds} seconds.`);
}

/** `1x2` for season 1, episode 2. */
export const number = (play: { season: number; episode: number }) => `${play.season}x${play.episode}`;

/**
 * A home with nothing set up but the made-up shows, on Monday 2 March 2026 at 8:00 AM. It is gone when the test is over.
 * `settings` stand in the state file before the first start.
 */
export async function home(test: TestContext, settings: Partial<Settings> = {}): Promise<Home> {
  const home = new Home();
  test.after(async () => {
    await home.stopServer();
    await home.hub.stop();
    await home.titles.stop();
    await home.subtitles.stop();
    rmSync(home.folder, { recursive: true, force: true });
  });
  await home.hub.start();
  await home.titles.start();
  await home.subtitles.start();
  for (const show of [LAMPS, FERRY, HARBOR, GARDEN]) home.titles.show(show);
  home.at('2026-03-02 08:00');
  writeFileSync(join(home.folder, 'state.json'), JSON.stringify({ settings }));
  await home.startServer();
  return home;
}
