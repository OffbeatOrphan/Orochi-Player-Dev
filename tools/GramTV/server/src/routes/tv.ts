// The TV's calls, as in ../../../API.md.
import type { Parts } from '../app.ts';
import { textOf } from '../ask.ts';
import { Refusal } from '../http.ts';
import type { Routes } from '../http.ts';
import type { TvEvent } from '../playback.ts';
import { subtitlePath } from './subtitles.ts';

const EVENTS: readonly unknown[] = ['started', 'ended', 'failed'] satisfies TvEvent[];

export function tvRoutes({ store, playback }: Parts): Routes {
  const settings = () => {
    const { subtitlesOn, prewarmMs, stallMs, retryMs, heartbeatMs } = store.state.settings;
    const subtitles = { on: subtitlesOn, language: 'en', preferHearingImpaired: true };
    return { subtitles, prewarmMs, stallMs, retryMs, heartbeatMs };
  };

  return {
    'POST /api/tv/next': ({ body: { after = null } }) => {
      if (after !== null && typeof after !== 'string') throw new Refusal(400, 'after is a playId or null.');
      const next = playback.next(after);
      const { retryMs, preparingMs } = store.state.settings;
      if (next.state === 'waiting') return { state: 'waiting', retryMs, settings: settings() };
      if (next.state === 'preparing') return { ...next, retryMs: preparingMs, settings: settings() };
      const { playId, show, season, episode, title, url, subtitle: kept } = next.play;
      // One that was made ready by an older version has no word of it.
      const subtitle = kept ? { url: subtitlePath(playId), hearingImpaired: kept.hearingImpaired } : null;
      return { state: 'ready', play: { playId, show, season, episode, title, url, subtitle }, settings: settings() };
    },

    'POST /api/tv/event': ({ body: { playId, event, reason } }) => {
      if (typeof playId !== 'string' || !EVENTS.includes(event)) throw new Refusal(400, 'That is no event of a Play.');
      playback.event(playId, event as TvEvent, textOf(reason, 200));
      return {};
    },
  };
}
