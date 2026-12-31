// What the page asks and changes about Lock In. How far it is comes with the blocks, in calendar.ts.
import type { Parts } from '../app.ts';
import { isDate } from '../clock.ts';
import { Refusal } from '../http.ts';
import type { Routes } from '../http.ts';
import { endsAt } from '../schedule.ts';

const MOST_PAUSE = 3600;
const MOST_CHECKS = 10_000;

export function lockInRoutes({ store, clock, hub, lockIn }: Parts): Routes {
  return {
    /** Locks in all that is on from a date to a date, both included. */
    'POST /api/lock-in': ({ body: { from, to } }) => {
      if (!isDate(from) || !isDate(to)) throw new Refusal(400, 'Those are no dates.');
      if (hub.host === null) throw new Refusal(400, 'There is no install link of Codename: Kaiju yet.');
      const blocks = store.state.blocks.filter(
        (block) => block.date >= from && block.date <= to && endsAt(block) > clock.now(),
      );
      if (!blocks.length) throw new Refusal(400, 'Nothing is on then that is still to come.');
      const open = blocks.filter(({ lock }) => !lock || lock.nothing);
      if (!open.length) throw new Refusal(400, 'All of it is locked in already.');
      lockIn.start(open.map(({ id }) => id));
      return {};
    },

    'POST /api/lock-in/stop': () => {
      lockIn.stop();
      return {};
    },

    'POST /api/lock-in/pace': ({ body: { pauseSeconds, perDay } }) => {
      if (!isWhole(pauseSeconds, 0, MOST_PAUSE)) {
        throw new Refusal(400, `The pause between two checks is 0 to ${MOST_PAUSE} seconds.`);
      }
      if (!isWhole(perDay, 1, MOST_CHECKS)) throw new Refusal(400, `The limit is 1 to ${MOST_CHECKS} checks a day.`);
      store.change(({ settings }) => {
        settings.checkPauseMs = pauseSeconds * 1000;
        settings.checksPerDay = perDay;
      });
      lockIn.goOn();
      return {};
    },
  };
}

function isWhole(number: unknown, least: number, most: number): number is number {
  return Number.isInteger(number) && (number as number) >= least && (number as number) <= most;
}
