// The TV as the page sees it, through its heartbeats: on or asleep, what it does, and the buttons pressed for it.
import { randomUUID } from 'node:crypto';

import type { Clock } from './clock.ts';
import type { Hub } from './hub.ts';
import type { Obeyed, Play, Playback } from './playback.ts';
import type { Store } from './store.ts';

export const DOES = ['playing', 'upNext', 'loading', 'waiting', 'menu'] as const;

export interface Beat {
  playId: string | null;
  state: (typeof DOES)[number];
  positionMs: number | null;
  durationMs: number | null;
  /** The last thing that went wrong there, until something plays again. */
  error: string | null;
  /** The commands it did. */
  done: string[];
}

export interface Command {
  id: string;
  do: 'skip' | 'skip-break' | 'switch';
}

/** Whether a click could be obeyed, or why not. */
export type Answered = Obeyed | 'asleep' | 'away';

export type Button = 'skip' | 'switch' | 'subtitles';

/** The last click on a button. */
export interface Press {
  id: string;
  at: number;
  /** When the TV did it. */
  doneAt: number | null;
  /** The TV went to sleep before it did it, and will not do it any more. */
  missed: boolean;
  /** For `skip`: show the Up Next break countdown before the next episode. */
  withBreak?: boolean;
}

export interface RemoteState {
  /** Since when the TV is on, or was the last time. */
  onSince: number | null;
  /** Its last heartbeat, up to a minute old: not every one is written down. */
  seenAt: number | null;
  presses: Partial<Record<Button, Press>>;
}

const SEEN_KEPT_MS = 60_000;
const COMMANDS = ['skip', 'switch'] as const;

export class Remote {
  readonly #store: Store;
  readonly #clock: Clock;
  readonly #hub: Hub;
  readonly #playback: Playback;
  #beat: Beat | null = null;
  #seenAt: number | null;

  constructor(store: Store, clock: Clock, hub: Hub, playback: Playback) {
    this.#store = store;
    this.#clock = clock;
    this.#hub = hub;
    this.#playback = playback;
    this.#seenAt = store.state.remote.seenAt;
  }

  // The TV

  /** Takes a heartbeat and gives what the TV is to do. */
  heartbeat(beat: Beat): Command[] {
    const now = this.#clock.now();
    const wasOn = this.isOn;
    const before = this.#beat;
    this.#beat = beat;
    this.#seenAt = now;
    if (!wasOn) {
      this.#store.note(({ remote }) => {
        for (const button of COMMANDS) if (isPending(remote.presses[button])) remote.presses[button].missed = true;
        remote.onSince = now;
        remote.seenAt = now;
      });
    } else if (now - (this.#store.state.remote.seenAt ?? 0) >= SEEN_KEPT_MS) {
      this.#saveSeen();
    }

    if (beat.error && beat.error !== before?.error) this.#playback.complaint(beat.error);
    this.#playback.refit();
    this.#settle(beat);
    const { presses } = this.#store.state.remote;
    return COMMANDS.flatMap((button) => {
      const press = presses[button];
      if (!isPending(press)) return [];
      const action: Command['do'] = button === 'skip' && press.withBreak ? 'skip-break' : button;
      return [{ id: press.id, do: action }];
    });
  }

  /** Notes which clicks are done by now. */
  #settle(beat: Beat): void {
    // A TV that went on by itself just before it heard of the click has left already what it was to leave.
    const playing = this.#playback.play(beat.playId);
    const wentOn = playing?.status === 'started' || playing?.status === 'ready';
    const isDone = (press: Press, button: string) =>
      press.doneAt === null && (beat.done.includes(press.id) || (!press.missed && (button === 'subtitles' || wentOn)));
    const { presses } = this.#store.state.remote;
    if (!Object.entries(presses).some(([button, press]) => isDone(press, button))) return;
    this.#store.note(({ remote }) => {
      for (const [button, press] of Object.entries(remote.presses)) {
        if (isDone(press, button)) Object.assign(press, { doneAt: this.#clock.now(), missed: false });
      }
    });
  }

  // The page

  get isOn(): boolean {
    const { heartbeatMs, missedBeats } = this.#store.state.settings;
    // Before the first heartbeat after a start of the server, all there is can be an old one.
    const unsure = this.#beat ? 0 : SEEN_KEPT_MS;
    return this.#seenAt !== null && this.#clock.now() - this.#seenAt <= heartbeatMs * missedBeats + unsure;
  }

  /** The last heartbeat, `null` while the TV is asleep. */
  get beat(): Beat | null {
    return this.isOn ? this.#beat : null;
  }

  get seenAt(): number | null {
    return this.#seenAt;
  }

  /** What the TV has: the Play on its screen, or the one its card counts down to, or else what it gets next. */
  get current(): Play | null {
    if (!this.isOn) return null;
    const { started, given, offered } = this.#playback;
    // The TV tells at once what it starts, before a heartbeat says so. And a server that just started heard none yet.
    const { onSince } = this.#store.state.remote;
    if (started && (this.#beat ? started.at > this.#seenAt! : started.at >= (onSince ?? 0))) return started;
    const told = this.#playback.play(this.#beat?.playId ?? null);
    const isThere = told?.status === 'started' || told?.status === 'ready' || told?.status === 'dropped';
    return isThere ? told : (given ?? offered);
  }

  /** `playId` is what the page showed when somebody clicked: that one, and never the one after it. */
  skip(playId: string, withBreak = false): Promise<Answered> {
    return this.#pressed('skip', () => this.#playback.skip(playId, withBreak), withBreak);
  }

  switchNow(): Promise<Answered> {
    return this.#pressed('switch', () => this.#playback.switchNow(this.current?.playId ?? null));
  }

  subtitles(on: boolean): void {
    this.#store.change((state) => {
      state.settings.subtitlesOn = on;
      state.remote.presses.subtitles = this.#press();
    });
  }

  close(): void {
    if (this.#seenAt !== this.#store.state.remote.seenAt) this.#saveSeen();
  }

  /** Without the Hub nothing could follow, and she would lose what plays. */
  async #pressed(button: 'skip' | 'switch', obey: () => Obeyed, withBreak = false): Promise<Answered> {
    if (!this.isOn) return 'asleep';
    if (!(await this.#hub.answers())) return 'away';
    const obeyed = obey();
    if (obeyed === 'heard') this.#store.note(({ remote }) => (remote.presses[button] = this.#press(withBreak)));
    return obeyed;
  }

  #press(withBreak = false): Press {
    return { id: randomUUID(), at: this.#clock.now(), doneAt: null, missed: false, ...(withBreak && { withBreak: true }) };
  }

  #saveSeen(): void {
    this.#store.note(({ remote }) => (remote.seenAt = this.#seenAt));
  }
}

function isPending(press: Press | undefined): press is Press {
  return press !== undefined && press.doneAt === null && !press.missed;
}
