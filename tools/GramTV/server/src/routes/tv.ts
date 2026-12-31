// The TV's calls, as in ../../../API.md.
import type { Parts } from '../app.ts';
import { textOf } from '../ask.ts';
import { timeOf } from '../clock.ts';
import { Refusal } from '../http.ts';
import type { Routes } from '../http.ts';
import type { TvEvent } from '../playback.ts';
import { DOES } from '../remote.ts';
import type { Beat } from '../remote.ts';
import type { Words } from '../store.ts';
import { subtitlePath } from './subtitles.ts';

const EVENTS: readonly unknown[] = ['started', 'ended', 'failed'] satisfies TvEvent[];

export function tvRoutes({ store, clock, hub, subtitles, playback, remote, titles }: Parts): Routes {
  const settings = () => {
    const { subtitlesOn, prepareMs, prewarmMs, upNextMs, welcomeMs, stallMs, retryMs, heartbeatMs } = store.state.settings;
    const subtitles = { on: subtitlesOn, language: 'en', preferHearingImpaired: true };
    const card = { greeting: greeting(store.state.words, clock.now()), signature: store.state.words.signature };
    return { subtitles, prepareMs, prewarmMs, upNextMs, welcomeMs, card, stallMs, retryMs, heartbeatMs };
  };

  return {
    'POST /api/tv/next': ({ body: { after = null, inMs, wake } }) => {
      if (after !== null && typeof after !== 'string') throw new Refusal(400, 'after is a playId or null.');
      const next = playback.next(after, msOf(inMs) ?? 0, wake === true);
      const { retryMs, preparingMs } = store.state.settings;
      if (next.state === 'waiting') return { state: 'waiting', retryMs, settings: settings() };
      if (next.state === 'preparing') return { ...next, retryMs: preparingMs, settings: settings() };
      const { playId, show, season, episode, title, url } = next.play;
      const found = subtitles.of(playId);
      const subtitle = found && { url: subtitlePath(playId), hearingImpaired: found.hearingImpaired };
      return { state: 'ready', play: { playId, show, season, episode, title, url, subtitle }, settings: settings() };
    },

    'POST /api/tv/event': async ({ body: { playId, event, reason, durationMs } }) => {
      if (typeof playId !== 'string' || !EVENTS.includes(event)) throw new Refusal(400, 'That is no event of a Play.');
      const play = playback.play(playId);
      // A video that failed can be another one than the episode.
      if (play && event !== 'failed') titles.learn(play.showId, msOf(durationMs) ?? 0);
      await playback.event(playId, event as TvEvent, hub.redact(textOf(reason, 200)));
      return {};
    },

    'POST /api/tv/heartbeat': ({ body: { playId = null, state, positionMs, durationMs, error, done } }) => {
      if (playId !== null && typeof playId !== 'string') throw new Refusal(400, 'playId is a playId or null.');
      if (!isDoing(state)) throw new Refusal(400, 'That is nothing a TV does.');
      const commands = remote.heartbeat({
        playId,
        state,
        positionMs: msOf(positionMs),
        durationMs: msOf(durationMs),
        error: hub.redact(textOf(error, 200)) || null,
        done: Array.isArray(done) ? done.filter((id) => typeof id === 'string') : [],
      });
      return { commands, settings: settings() };
    },
  };
}

function isDoing(state: unknown): state is Beat['state'] {
  return (DOES as readonly unknown[]).includes(state);
}

/** Milliseconds from the TV, `null` when it has none to tell. */
function msOf(from: unknown): number | null {
  return typeof from === 'number' && Number.isFinite(from) && from >= 0 ? from : null;
}

/** For the time of day: morning from 4 AM, afternoon from noon, evening from 5 PM until the morning. */
function greeting(words: Words, now: number): string {
  const time = timeOf(now);
  if (time < '04:00' || time >= '17:00') return words.evening;
  return time < '12:00' ? words.morning : words.afternoon;
}
