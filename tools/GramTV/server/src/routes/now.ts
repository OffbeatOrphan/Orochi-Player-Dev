// What the Now Playing bar shows, and its buttons.
import type { Parts } from '../app.ts';
import { dateOf, timeOf } from '../clock.ts';
import { Refusal } from '../http.ts';
import type { Routes } from '../http.ts';
import type { Play } from '../playback.ts';

const WHY_NOT = {
  asleep: 'The TV is asleep. It follows the schedule when it is turned on.',
  away: 'Codename: Kaiju does not answer, so nothing could follow. The TV goes on with what it has.',
  over: 'That episode is over already.',
  same: 'The TV has the right show already.',
  nothing: 'There is nothing else to play right now, so the TV goes on with this.',
};

export function nowRoutes({ store, clock, playback, remote }: Parts): Routes {
  /** An episode with the time it starts, `null` when it plays or as soon as it is ready. */
  const shown = ({ playId, showId, show, season, episode, title, why, status, playsAt }: Play) => {
    const isLater = status !== 'started' && playsAt > clock.now();
    return { playId, showId, show, season, episode, title, why, startsAt: isLater ? when(playsAt) : null };
  };

  const now = () => {
    const { settings, playback: { problems }, remote: { onSince, presses } } = store.state;
    const { beat, isOn, seenAt, current } = remote;
    const isPlaying = current !== null && current.playId === beat?.playId;
    const next = playback.offered;
    const state = isOn ? 'on' : seenAt === null ? 'never' : 'asleep';
    return {
      today: dateOf(clock.now()),
      refreshMs: settings.heartbeatMs,
      tv: { state, since: when(isOn ? onSince : seenAt), doing: beat?.state ?? null },
      play: current && {
        ...shown(current),
        positionMs: isPlaying ? beat.positionMs : null,
        durationMs: isPlaying ? beat.durationMs : null,
      },
      next: isOn && next && next.playId !== current?.playId ? shown(next) : null,
      waitsFor: current ? null : playback.waitsFor,
      subtitlesOn: settings.subtitlesOn,
      presses: Object.fromEntries(
        Object.entries(presses).map(([button, { at, doneAt, missed }]) => {
          const isLost = missed || (button !== 'subtitles' && doneAt === null && !isOn);
          return [button, { at: when(at), doneAt: when(doneAt), missed: isLost }];
        }),
      ),
      problems: problems.map(({ at, what, episode }) => ({ at: when(at), what, episode })).reverse(),
    };
  };

  return {
    'GET /api/now': now,

    'POST /api/skip': async ({ body: { playId, withBreak = false } }) => {
      if (typeof playId !== 'string') throw new Refusal(400, 'Say which episode to skip.');
      if (typeof withBreak !== 'boolean') throw new Refusal(400, 'withBreak is true or false.');
      const obeyed = await remote.skip(playId, withBreak);
      if (obeyed !== 'heard') throw new Refusal(409, WHY_NOT[obeyed]);
      return now();
    },

    'POST /api/switch': async () => {
      const obeyed = await remote.switchNow();
      if (obeyed !== 'heard') throw new Refusal(409, WHY_NOT[obeyed]);
      return now();
    },

    'POST /api/subtitles': ({ body: { on } }) => {
      if (typeof on !== 'boolean') throw new Refusal(400, 'Subtitles are on or off.');
      remote.subtitles(on);
      return now();
    },
  };
}

function when(moment: number | null): { date: string; time: string } | null {
  return moment === null ? null : { date: dateOf(moment), time: timeOf(moment) };
}
