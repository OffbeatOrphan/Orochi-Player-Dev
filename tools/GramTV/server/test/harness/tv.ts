// A small stand-in of the TV app: it asks, plays, sends heartbeats and does what the commands say, like the real one.
import { until } from './index.ts';
import type { Home, Json } from './index.ts';

export class StandInTv {
  /** What is on its screen. */
  playing: Json = null;
  /** Every episode it started. */
  readonly seen: Json[] = [];
  subtitlesOn = true;
  positionMs = 0;
  readonly durationMs = 30 * 60_000;

  readonly #home: Home;
  #last: string | null = null;
  #wake = true;
  #done: string[] = [];
  #isOn = true;
  #running: Promise<void> = Promise.resolve();

  constructor(home: Home) {
    this.#home = home;
  }

  /** Turned on: it goes on by itself until `turnOff`. */
  turnOn(): void {
    this.#isOn = true;
    this.#wake = true;
    this.#last = null;
    this.playing = null;
    this.#running = this.#run();
  }

  async turnOff(): Promise<void> {
    this.#isOn = false;
    await this.#running;
  }

  /** Its episode is this far. */
  async reaches(positionMs: number): Promise<void> {
    await until(() => this.playing);
    this.positionMs = positionMs;
  }

  /** What plays now comes to its end, or breaks for a `reason`. */
  async over(reason: string | null = null): Promise<void> {
    const { playId } = await until(() => this.playing);
    this.playing = null;
    await this.#home.event(playId, reason ? 'failed' : 'ended', { reason });
  }

  async #run(): Promise<void> {
    while (this.#isOn) {
      await this.#beat();
      if (!this.playing) await this.#ask();
      await new Promise((done) => setTimeout(done, 20));
    }
  }

  async #beat(): Promise<void> {
    const { body } = await this.#home.post('/api/tv/heartbeat', {
      playId: this.playing?.playId ?? null,
      state: this.playing ? 'playing' : 'loading',
      positionMs: this.positionMs,
      durationMs: this.durationMs,
      error: null,
      version: 'stand-in',
      done: this.#done,
    });
    this.#done = body.commands.map((command: Json) => command.id);
    this.subtitlesOn = body.settings.subtitles.on;
    if (this.#done.length) this.playing = null;
  }

  async #ask(): Promise<void> {
    const answer = await this.#home.next(this.#last, this.#wake);
    this.#wake = false;
    if (answer.state !== 'ready') return;
    this.playing = answer.play;
    this.positionMs = 0;
    this.#last = answer.play.playId;
    this.seen.push(answer.play);
    await this.#home.event(answer.play.playId, 'started');
  }
}
