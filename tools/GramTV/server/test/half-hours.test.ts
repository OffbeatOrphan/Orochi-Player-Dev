// A day of blocks as short as one episode: each show stays near its time, whatever the breaks add up to.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FERRY, GARDEN, HARBOR, home, LAMPS } from './harness/index.ts';
import type { Home, Json } from './harness/index.ts';

const MONDAY = '2026-03-02';
const SHOWS = [LAMPS, FERRY, HARBOR, GARDEN];
const at = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const time = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

/** Fills the day with blocks one after the other, and gives them. */
async function fill(h: Home, from: string, to: string, long = 30, more: (n: number) => object = () => ({})): Promise<Json[]> {
  const put = [];
  for (let start = at(from), n = 0; start < at(to); start += long, n++) {
    put.push({ showId: SHOWS[n % SHOWS.length]!.id, date: MONDAY, start: time(start), end: time(start + long), ...more(n) });
  }
  return (await h.post('/api/schedule', { put })).body.blocks;
}

/** Plays like the TV from a time on, each episode so many minutes and then the break, and gives when each began. */
async function day(h: Home, from: string, to: string, long: (play: Json) => number): Promise<{ show: string; began: number }[]> {
  const seen = [];
  let after: string | null = null;
  for (let now = at(from); now < at(to); ) {
    h.at(`${MONDAY} ${time(now)}`);
    const play = await h.play(after, after === null);
    await h.event(play.playId, 'started');
    seen.push({ show: play.show, began: now });
    now += long(play);
    h.at(`${MONDAY} ${time(now)}`);
    await h.event(play.playId, 'ended', { durationMs: long(play) * 60_000 });
    after = play.playId;
    now += 3;
  }
  return seen;
}

test('in a whole day of half hours every show is on, never far from its time, and no later in the evening', async (t) => {
  const h = await home(t);
  await h.connect();
  const blocks = await fill(h, '08:00', '22:00');
  const seen = await day(h, '08:00', '22:00', () => 22);
  const off: number[] = [];
  let last = -1;
  for (const block of blocks) {
    const first = seen.findIndex(({ show }, n) => n > last && show === block.show);
    assert.ok(first >= 0, `${block.show} of ${block.start} was not on`);
    // Nothing else was on out of its turn.
    assert.ok(seen.slice(last + 1, first).every(({ show }) => last >= 0 && show === seen[last]!.show), block.start);
    off.push(seen[first]!.began - at(block.start));
    last = first;
  }
  assert.ok(off.every((minutes) => Math.abs(minutes) <= 15), off.join(' '));
  const worst = (some: number[]) => Math.max(...some.map(Math.abs));
  assert.ok(worst(off.slice(14)) <= worst(off.slice(0, 14)), off.join(' '));
});

test('Lock In counts one episode for half an hour of a short show, when another block follows', async (t) => {
  const h = await home(t);
  const blocks = await fill(h, '09:00', '11:00');
  // After the last one nothing follows, so it goes on until its end.
  assert.deepEqual(blocks.map(({ episodes }) => episodes.length), [1, 1, 1, 2]);
  const hours = await h.post('/api/schedule', {
    put: ['12:00', '13:00'].map((start) => ({ showId: LAMPS.id, date: MONDAY, start, end: time(at(start) + 60) })),
  });
  assert.deepEqual(hours.body.blocks.map(({ episodes }: Json) => episodes.length), [2, 3]);
});

test('a first episode always plays, however late, and a block that begins early is not begun again', async (t) => {
  const h = await home(t);
  await h.connect();
  await fill(h, '09:00', '10:30');
  // Turned on 2 minutes before the first block is over.
  const seen = await day(h, '09:28', '10:30', () => 22);
  assert.deepEqual(seen.slice(0, 3).map(({ show, began }) => `${show} ${time(began)}`), [
    'The Lamp Makers 09:28',
    'Ferry Lane 09:53',
    'Harbor Nights 10:18',
  ]);
});

test('a Must-See block that goes by while a long episode is on comes right after it', async (t) => {
  const h = await home(t);
  h.titles.show({ id: 'tt0000005', name: 'The Raincoat', runtime: '90 min', seasons: [9] });
  await h.connect();
  await h.block({ id: 'tt0000005' }, MONDAY, '09:00-11:30');
  await h.block(LAMPS, MONDAY, '11:30-12:00', { mustSee: true });
  await h.block(FERRY, MONDAY, '12:00-13:00');
  // More than half of a second one fits, so that one is on until 12:03.
  const seen = await day(h, '09:00', '12:50', ({ show }) => (show === 'The Raincoat' ? 90 : 22));
  assert.deepEqual(seen.slice(0, 3).map(({ show, began }) => `${show} ${time(began)}`), [
    'The Raincoat 09:00',
    'The Raincoat 10:33',
    'The Lamp Makers 12:06',
  ]);
  // Only once, and then the clock again.
  assert.equal(seen[3]!.show, 'Ferry Lane');
});
