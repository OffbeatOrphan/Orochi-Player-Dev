// The proposal of "Build my week". What the page draws and puts on the schedule from it is in page.test.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';

// @ts-expect-error The page's own code has no types.
import { intoFreeTime, proposeWeek, swapShow } from '../web/build-week.js';
// @ts-expect-error The same.
import { usualLength } from '../web/times.js';
import type { Json } from './harness/index.ts';

const WEEK = [2, 3, 4, 5, 6, 7, 8].map((day) => `2026-03-0${day}`);
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const show = (id: string, minutes = 22, more: object = {}) => ({ id, name: id, minutes, isFavorite: false, mustWatch: null, ...more });
const SHOWS = [show('lamps'), show('ferry', 48), show('harbor', 25, { isFavorite: true }), show('garden'), show('pier')];
const HOURS = { from: '08:00', to: '22:00', peakFrom: '17:00', peakTo: '21:00', isMixed: false };
const propose = (more: object = {}): Json[] => proposeWeek({ shows: SHOWS, dates: WEEK, ...HOURS, ...more });
const day = (blocks: Json[], date = WEEK[0]) => blocks.filter((block) => block.day === date);
const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const long = ({ start, end }: Json) => (minutes(end) - minutes(start) + 1440) % 1440 || 1440;
const isPeak = ({ start }: Json) => start >= '17:00' && start < '21:00';

/** What must be so for every proposal: nothing is free, and no show comes twice in a row. */
function isFull(blocks: Json[], from: string, to: string): void {
  assert.equal(blocks[0].start, from);
  assert.equal(blocks.at(-1).end, to);
  blocks.slice(1).forEach((block, at) => {
    assert.equal(block.start, blocks[at]!.end);
    assert.notEqual(block.showId, blocks[at]!.showId);
  });
}

test('the usual block is one episode with its break in whole half hours, and may run over by 5 minutes', () => {
  const long = (minutes: number | null, inARow?: number) => usualLength({ minutes, breakMinutes: 3 }, inARow);
  assert.deepEqual([22, 30, 31, 33, 45, 60, 92, null].map((minutes) => long(minutes)), [30, 30, 30, 60, 60, 60, 90, 60]);
  assert.deepEqual([1, 2, 3].map((inARow) => long(22, inARow)), [30, 60, 90]);
  assert.deepEqual([1, 2, 3].map((inARow) => long(45, inARow)), [60, 120, 150]);
});

test('every day is full from the first time to the last, one episode at a time or more, with the same shows at the same times', () => {
  for (const [from, to] of [['08:00', '22:00'], ['09:30', '12:00'], ['18:00', '01:30']] as const) {
    for (let round = 0; round < 50; round++) {
      const inARow = 1 + (round % 3);
      const blocks = propose({ from, to, inARow });
      isFull(day(blocks), from, to);
      // Only the last one can be shorter, where the evening ends.
      const usual = (id: string) => usualLength(SHOWS.find((one) => one.id === id), inARow);
      for (const block of day(blocks).filter(({ start, end }) => end !== to && !isPeak({ start: end }) && start < '16:00')) {
        assert.equal(long(block), usual(block.showId), `${block.showId} ${block.start} to ${block.end}`);
      }
      for (const block of blocks) assert.ok(long(block) >= 30 && long(block) <= usual(block.showId) + 29);
      // Half an hour that is left goes to a show that fits in it.
      if (inARow === 1) assert.ok(blocks.every((block) => long(block) === usual(block.showId)));
      const times = (date: string) => day(blocks, date).map(({ showId, start, end }) => [showId, start, end]);
      for (const date of WEEK) assert.deepEqual(times(date), times(WEEK[0]!));
    }
  }
  // What begins after midnight stands on the next date.
  const late = propose({ from: '22:00', to: '02:00' });
  assert.ok(day(late).every(({ date, start }) => date === (start < '12:00' ? '2026-03-03' : '2026-03-02')));
});

test('a favorite has the peak hours, and comes more often than any other', () => {
  for (let round = 0; round < 50; round++) {
    const monday = day(propose());
    const count = (id: string, blocks = monday) => blocks.filter(({ showId }) => showId === id).length;
    // Never twice in a row, so another one is between.
    assert.ok(monday.filter(isPeak).slice(0, 2).some(({ showId }) => showId === 'harbor'));
    assert.ok(count('harbor', monday.filter(isPeak)) >= Math.floor(monday.filter(isPeak).length / 2));
    for (const { id } of SHOWS) if (id !== 'harbor') assert.ok(count('harbor') > count(id), monday.map(({ showId }) => showId).join());

    const two = SHOWS.map((one) => ({ ...one, isFavorite: ['harbor', 'garden'].includes(one.id) }));
    assert.ok(day(propose({ shows: two })).filter(isPeak).every(({ showId }) => ['harbor', 'garden'].includes(showId)));
  }
});

test('a must-watch show is on exactly at its time and on its days, whatever is shuffled around it', () => {
  const shows = [
    ...SHOWS,
    show('news', 30, { mustWatch: { start: '18:30', days: EVERY_DAY } }),
    show('quiz', 45, { mustWatch: { start: '10:00', days: [0, 2] } }),
  ];
  for (let round = 0; round < 50; round++) {
    for (const isMixed of [false, true]) {
      const blocks = propose({ shows, isMixed });
      const fixed = blocks.filter(({ mustSee }) => mustSee).map(({ date, showId, start, end }) => `${date} ${showId} ${start}-${end}`);
      assert.deepEqual(
        fixed.sort(),
        [...WEEK.map((date) => `${date} news 18:30-19:00`), '2026-03-02 quiz 10:00-11:00', '2026-03-04 quiz 10:00-11:00'].sort(),
      );
      for (const date of WEEK) isFull(day(blocks, date), '08:00', '22:00');
      if (isMixed) continue;
      const rest = (date: string) => day(blocks, date).filter(({ start }) => start < '10:00' || start >= '11:00').map(({ showId, start }) => [showId, start]);
      for (const date of WEEK) assert.deepEqual(rest(date), rest(WEEK[0]!));
    }
  }
  // Two at the same time come one after the other, and one can be outside of the hours.
  const both = [show('news', 30, { mustWatch: { start: '18:30', days: [0] } }), show('quiz', 30, { mustWatch: { start: '18:30', days: [0] } })];
  const early = show('bread', 22, { mustWatch: { start: '06:00', days: [0] } });
  assert.deepEqual(
    day(propose({ shows: [...SHOWS, ...both, early] })).filter(({ mustSee }) => mustSee).map(({ showId, start }) => [showId, start]),
    [['bread', '06:00'], ['news', '18:30'], ['quiz', '19:00']],
  );
});

test('with only favorites, or with none, all shows have their turn, and another one begins each time', () => {
  for (const isFavorite of [true, false]) {
    const shows = SHOWS.map((one) => ({ ...one, isFavorite }));
    let first;
    for (let round = 0; round < 50; round++) {
      const monday = day(propose({ shows, notFirst: first }));
      assert.notEqual(monday[0].showId, first);
      first = monday[0].showId;
      assert.equal(new Set(monday.map(({ showId }) => showId)).size, SHOWS.length);
    }
  }
});

test('mixed up, the days differ, and one show alone still fills them', () => {
  const blocks = propose({ isMixed: true });
  const order = new Set(WEEK.map((date) => day(blocks, date).map(({ showId }) => showId).join()));
  assert.ok(order.size > 1);
  const alone = day(propose({ shows: [SHOWS[0]], to: '12:00' }));
  assert.equal(alone.reduce((sum, block) => sum + long(block), 0), 240);
});

test('a swap puts another show there, on every day unless they are mixed up, and not beside itself', () => {
  for (const isMixed of [false, true]) {
    const blocks = propose({ isMixed });
    const old = day(blocks)[1];
    const swapped: Json[] = swapShow(blocks, old, SHOWS, isMixed);
    const changed = swapped.filter((block, at) => block.showId !== blocks[at]!.showId);
    if (isMixed) assert.deepEqual(changed.map(({ day }) => day), [WEEK[0]]);
    else assert.equal(changed.length, 7);
    const monday = day(swapped);
    assert.notEqual(monday[1].showId, monday[0].showId);
    assert.notEqual(monday[1].showId, monday[2].showId);
  }
});

test('a proposal goes only where it is free and still to come', () => {
  const at = (start: string, end: string, date = WEEK[1]!) => ({ showId: 'lamps', date, start, end });
  const there = [at('08:30', '09:15'), at('23:00', '00:45'), at('10:00', '10:10')];
  const wanted = [at('08:00', '10:00', WEEK[0]), at('08:00', '10:00'), at('10:00', '12:00'), at('00:15', '02:00', WEEK[2])];
  const found = intoFreeTime(wanted, there, { today: WEEK[1], time: '07:00' });
  assert.deepEqual(
    found.map(({ date, start, end }: Json) => `${date} ${start}-${end}`),
    // What is left over of a block is worth it from half an hour on.
    ['2026-03-03 08:00-08:30', '2026-03-03 09:15-10:00', '2026-03-03 10:10-12:00', '2026-03-04 00:45-02:00'],
  );
});
