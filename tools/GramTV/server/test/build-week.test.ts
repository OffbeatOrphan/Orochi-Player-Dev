// The proposal of "Build my week". What the page draws and puts on the schedule from it is in page.test.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';

// @ts-expect-error The page's own code has no types.
import { intoFreeTime, proposeWeek, swapShow } from '../web/build-week.js';
import type { Json } from './harness/index.ts';

const WEEK = [2, 3, 4, 5, 6, 7, 8].map((day) => `2026-03-0${day}`);
const show = (id: string, minutes: number, isStarred = false) => ({ id, name: id, minutes, isStarred });
const SHOWS = [show('lamps', 22), show('ferry', 48), show('harbor', 25, true), show('garden', 22)];
const day = (blocks: Json[], date = WEEK[0]) => blocks.filter((block) => block.date === date);
const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const long = ({ start, end }: Json) => (minutes(end) - minutes(start) + 1440) % 1440 || 1440;

test('every day is full from the first time to the last, in blocks of 1 to 2 hours, the starred show first', () => {
  for (const [from, to, total] of [['08:00', '22:00', 840], ['09:30', '12:00', 150], ['18:00', '01:30', 450]] as const) {
    for (let round = 0; round < 50; round++) {
      const blocks = proposeWeek({ shows: SHOWS, dates: WEEK, from, to, isMixed: false });
      const monday = day(blocks);
      assert.equal(monday[0].start, from);
      assert.equal(monday.at(-1).end, to);
      assert.equal(monday.reduce((sum, block) => sum + long(block), 0), total);
      monday.forEach((block, at) => {
        assert.ok(long(block) >= 60 && long(block) <= 120, `${block.start} to ${block.end}`);
        if (at) assert.equal(block.start, monday[at - 1].end);
        if (at) assert.notEqual(block.showId, monday[at - 1].showId);
      });
      assert.deepEqual(monday.filter(({ mustSee }) => mustSee).map(({ showId, start }) => [showId, start]), [['harbor', from]]);
      const times = (date: string) => day(blocks, date).map(({ showId, start, end }) => [showId, start, end]);
      for (const date of WEEK) assert.deepEqual(times(date), times(WEEK[0]!));
    }
  }
});

test('mixed up, the days differ, and one show alone still fills them', () => {
  const blocks = proposeWeek({ shows: SHOWS, dates: WEEK, from: '08:00', to: '22:00', isMixed: true });
  const order = new Set(WEEK.map((date) => day(blocks, date).map(({ showId }) => showId).join()));
  assert.ok(order.size > 1);
  for (const date of WEEK) assert.equal(day(blocks, date)[0].showId, 'harbor');
  const alone = proposeWeek({ shows: [SHOWS[0]], dates: [WEEK[0]], from: '08:00', to: '12:00', isMixed: false });
  assert.equal(alone.reduce((sum: number, block: Json) => sum + long(block), 0), 240);
});

test('a swap puts another show there, on every day unless they are mixed up, and not beside itself', () => {
  for (const isMixed of [false, true]) {
    const blocks = proposeWeek({ shows: SHOWS, dates: WEEK, from: '08:00', to: '14:00', isMixed });
    const old = day(blocks)[1];
    const swapped = swapShow(blocks, old, SHOWS, isMixed);
    const changed = swapped.filter((block: Json, at: number) => block.showId !== blocks[at].showId);
    assert.equal(changed.length, isMixed ? 1 : 7);
    const monday = day(swapped);
    assert.notEqual(monday[1].showId, monday[0].showId);
    if (monday[2]) assert.notEqual(monday[1].showId, monday[2].showId);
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
