// The schedule as the page changes it: blocks, their episodes, Copy Day and Copy Week.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FERRY, home, LAMPS, number, until } from './harness/index.ts';
import type { Home, Json } from './harness/index.ts';

const MONDAY = '2026-03-02';
const TUESDAY = '2026-03-03';

/** The blocks from a date on, each as `2026-03-03 09:00-10:00 Ferry Lane`. */
async function schedule(h: Home, from = MONDAY): Promise<string[]> {
  const { blocks } = (await h.get(`/api/blocks?from=${from}`)).body;
  return blocks.map(({ date, start, end, show }: Json) => `${date} ${start}-${end} ${show}`);
}

test('a block can be changed and taken off again', async (t) => {
  const h = await home(t);
  const block = await h.block(LAMPS, TUESDAY, '09:00-10:00');
  await h.block(FERRY, TUESDAY, '12:00-13:00');
  const change = (more: object) =>
    h.post('/api/blocks', { id: block.id, showId: FERRY.id, date: TUESDAY, start: '09:30', end: '11:00', ...more });

  const changed = await change({ mustSee: true });
  assert.equal(changed.status, 200);
  assert.equal(changed.body.block.id, block.id);
  assert.equal(changed.body.block.mustSee, true);
  assert.deepEqual(await schedule(h), ['2026-03-03 09:30-11:00 Ferry Lane', '2026-03-03 12:00-13:00 Ferry Lane']);
  assert.equal((await change({ end: '12:30' })).status, 409);
  assert.equal((await change({ id: 'no-such-block' })).status, 404);
  assert.equal((await change({ id: 7 })).status, 404);

  assert.equal((await h.post('/api/blocks/remove', { id: block.id })).status, 200);
  assert.equal((await h.post('/api/blocks/remove', { id: block.id })).status, 404);
  assert.deepEqual(await schedule(h), ['2026-03-03 12:00-13:00 Ferry Lane']);
});

test('changing other days, or even the block that is on, leaves alone what plays', async (t) => {
  const h = await home(t);
  await h.connect();
  const on = await h.block(LAMPS, MONDAY, '09:00-12:00');
  const later = await h.block(FERRY, TUESDAY, '09:00-10:00');
  h.at(`${MONDAY} 09:10`);
  const play = await h.play();
  await h.event(play.playId, 'started');
  await h.post('/api/blocks/remove', { id: later.id });
  await h.post('/api/blocks', { id: on.id, showId: FERRY.id, date: MONDAY, start: '09:00', end: '12:00' });
  await h.event(play.playId, 'ended');
  const next = await h.play(play.playId);
  assert.equal(`${next.show} ${number(next)}`, 'Ferry Lane 1x1');
});

/** The episodes each block from a date on shows, as `1x1 1x2 1x3`. */
async function episodes(h: Home, from = MONDAY): Promise<string[]> {
  const { blocks } = (await h.get(`/api/blocks?from=${from}`)).body;
  return blocks.map((block: Json) => block.episodes.map(number).join(' '));
}

test('a show goes through its episodes from block to block, and after the last one starts with the first', async (t) => {
  const h = await home(t);
  // An hour takes 3 episodes of 22 minutes. The Lamp Makers have 3 in the first season and 2 in the second.
  await h.block(LAMPS, '2026-03-05', '09:00-10:00');
  await h.block(FERRY, '2026-03-04', '09:00-09:40');
  await h.block(LAMPS, TUESDAY, '09:00-10:00');
  await h.block(LAMPS, TUESDAY, '23:30-00:30');
  assert.deepEqual(await episodes(h), ['1x1 1x2 1x3', '2x1 2x2 1x1', '1x1 1x2', '1x2 1x3 2x1']);
  const [first] = (await h.get(`/api/blocks?from=${TUESDAY}`)).body.blocks;
  assert.deepEqual(first.episodes[0], { season: 1, episode: 1, title: 'The Lamp Makers 1x1', checked: false, used: false });
});

test('the episodes ahead follow what the TV played', async (t) => {
  const h = await home(t);
  await h.connect();
  await h.block(LAMPS, MONDAY, '09:00-10:00');
  await h.block(LAMPS, TUESDAY, '09:00-10:00');
  h.at(`${MONDAY} 09:00`);
  const first = await h.play();
  await h.event(first.playId, 'started');
  h.later(10);
  assert.deepEqual(await episodes(h), ['1x2 1x3', '2x1 2x2 1x1']);
  // It was off for the rest of the hour, so Tuesday goes on where the TV stopped.
  h.at(`${MONDAY} 10:00`);
  assert.deepEqual(await episodes(h), ['', '1x2 1x3 2x1']);
});

test('Copy Day repeats a day on several dates, and each show goes on with its episodes', async (t) => {
  const h = await home(t);
  await h.block(LAMPS, TUESDAY, '09:00-09:40', { mustSee: true });
  await h.block(LAMPS, TUESDAY, '23:30-00:10');
  const copied = await h.post('/api/copy-day', { from: TUESDAY, to: ['2026-03-04', '2026-03-10'] });
  assert.equal(copied.body.copied, 4);
  assert.deepEqual(await schedule(h), [
    '2026-03-03 09:00-09:40 The Lamp Makers',
    '2026-03-03 23:30-00:10 The Lamp Makers',
    '2026-03-04 09:00-09:40 The Lamp Makers',
    '2026-03-04 23:30-00:10 The Lamp Makers',
    '2026-03-10 09:00-09:40 The Lamp Makers',
    '2026-03-10 23:30-00:10 The Lamp Makers',
  ]);
  assert.deepEqual(await episodes(h), ['1x1 1x2', '1x3 2x1', '2x2 1x1', '1x2 1x3', '2x1 2x2', '1x1 1x2']);
  const { blocks } = (await h.get(`/api/blocks?from=2026-03-10`)).body;
  assert.deepEqual(blocks.map((block: Json) => block.mustSee), [true, false]);
});

test('Copy Week repeats Monday to Sunday in several weeks', async (t) => {
  const h = await home(t);
  await h.block(LAMPS, MONDAY, '09:00-10:00');
  await h.block(FERRY, '2026-03-08', '20:00-01:00');
  await h.block(FERRY, '2026-03-09', '12:00-13:00');
  // Any date of a week stands for the week.
  const copied = await h.post('/api/copy-week', { from: '2026-03-04', to: ['2026-03-16', '2026-03-25'] });
  assert.equal(copied.body.copied, 4);
  assert.deepEqual(await schedule(h, '2026-03-10'), [
    '2026-03-16 09:00-10:00 The Lamp Makers',
    '2026-03-22 20:00-01:00 Ferry Lane',
    '2026-03-23 09:00-10:00 The Lamp Makers',
    '2026-03-29 20:00-01:00 Ferry Lane',
  ]);
});

test('a copy first says what it would take off, and only then does it', async (t) => {
  const h = await home(t);
  await h.block(LAMPS, TUESDAY, '22:00-01:00');
  const day = await h.block(FERRY, '2026-03-05', '08:00-09:00');
  const early = await h.block(FERRY, '2026-03-06', '00:30-02:00');
  await h.block(FERRY, '2026-03-06', '02:00-03:00');
  const before = await schedule(h);
  const copy = (more: object = {}) => h.post('/api/copy-day', { from: TUESDAY, to: ['2026-03-05'], ...more });

  const asked = await copy();
  assert.equal(asked.body.copied, 0);
  assert.deepEqual(asked.body.instead, [day, early]);
  assert.deepEqual(await schedule(h), before);
  // One that came on the schedule since then is not taken off unseen.
  assert.equal((await copy({ replace: [day.id] })).body.copied, 0);
  assert.deepEqual(await schedule(h), before);

  assert.equal((await copy({ replace: [day.id, early.id] })).body.copied, 1);
  assert.deepEqual(await schedule(h, '2026-03-05'), [
    '2026-03-05 22:00-01:00 The Lamp Makers',
    '2026-03-06 02:00-03:00 Ferry Lane',
  ]);
});

test('a copy leaves alone what is over', async (t) => {
  const h = await home(t);
  await h.block(LAMPS, MONDAY, '09:00-10:00');
  await h.block(FERRY, MONDAY, '20:00-21:00');
  await h.block(FERRY, '2026-03-09', '08:00-09:00');
  await h.block(FERRY, '2026-03-10', '09:00-10:00');
  await h.block(FERRY, '2026-03-10', '20:00-21:00');
  h.at('2026-03-10 11:00');
  assert.equal((await h.post('/api/copy-day', { from: '2026-03-10', to: ['2026-03-09'] })).status, 400);
  const { blocks } = (await h.get('/api/blocks?from=2026-03-10')).body;
  // Monday's blocks would come to a Monday that is over.
  assert.equal((await h.post('/api/copy-week', { from: MONDAY, to: ['2026-03-09'] })).status, 400);
  await h.post('/api/copy-day', { from: MONDAY, to: ['2026-03-10'], replace: [blocks[1].id] });
  assert.deepEqual(await schedule(h, '2026-03-09'), [
    '2026-03-09 08:00-09:00 Ferry Lane',
    '2026-03-10 09:00-10:00 Ferry Lane',
    '2026-03-10 20:00-21:00 Ferry Lane',
  ]);
});

test('a copy that makes no sense is refused', async (t) => {
  const h = await home(t);
  await h.block(LAMPS, TUESDAY, '00:00-02:00');
  await h.block(FERRY, TUESDAY, '23:00-01:00');
  const copy = (body: object) => h.post('/api/copy-day', { from: TUESDAY, to: ['2026-03-05'], ...body });
  for (const bad of [
    { from: 'monday' },
    { from: '2026-03-20' },
    { to: [] },
    { to: '2026-03-05' },
    { to: ['2026-03-05', 7] },
    { to: [TUESDAY] },
    { to: ['2026-03-01'] },
    { to: Array.from({ length: 100 }, () => '2026-03-05') },
    { replace: 'all' },
  ]) {
    assert.equal((await copy(bad)).status, 400, JSON.stringify(bad));
  }
  // What runs past midnight would meet what the next day begins with.
  const meets = await copy({ to: ['2026-03-04', '2026-03-05'] });
  assert.equal(meets.status, 409);
  assert.match(meets.body.error, /Ferry Lane/);
  assert.equal((await schedule(h)).length, 2);
  // The same date twice is one copy.
  assert.equal((await copy({ to: ['2026-03-05', '2026-03-05'] })).body.copied, 2);
});

test('the break between two episodes counts as time in a block', async (t) => {
  const h = await home(t, { upNextMs: 5 * 60_000 });
  // 22 minutes and 5 of break: the third episode would begin at 9:54.
  await h.block(LAMPS, TUESDAY, '09:00-09:54');
  await h.block(LAMPS, TUESDAY, '10:00-10:55');
  assert.deepEqual(await episodes(h), ['1x1 1x2', '1x3 2x1 2x2']);
  const usual = await home(t);
  await usual.block(LAMPS, TUESDAY, '09:00-09:54');
  assert.deepEqual(await episodes(usual), ['1x1 1x2 1x3']);
});

const hour = (show: { id: string }, date: string, times: string, more: object = {}) => {
  const [start, end] = times.split('-');
  return { showId: show.id, date, start, end, ...more };
};

test('many blocks are put on and taken off at once, or nothing is changed', async (t) => {
  const h = await home(t);
  const there = await h.block(LAMPS, '2026-03-05', '10:00-11:00');
  const change = (put: unknown, remove: unknown = []) => h.post('/api/schedule', { put, remove });
  const taken = await change([hour(FERRY, TUESDAY, '09:30-10:30'), hour(FERRY, '2026-03-05', '09:30-10:30')]);
  assert.equal(taken.status, 409);
  assert.equal(taken.body.error, 'The Lamp Makers is on already on Thursday, March 5, from 10:00 AM to 11:00 AM.');
  // Two of the new ones, a block that is not there, one that is over, and what is no block.
  assert.equal((await change([hour(FERRY, TUESDAY, '09:00-11:00'), hour(LAMPS, TUESDAY, '10:00-12:00')])).status, 409);
  assert.equal((await change([hour(FERRY, TUESDAY, '09:00-11:00')], ['nothing'])).status, 404);
  assert.equal((await change([hour(FERRY, TUESDAY, '09:00-11:00'), hour(FERRY, '2026-03-01', '09:00-11:00')])).status, 400);
  assert.equal((await change([{ ...there, lock: {} }], [there.id])).status, 400);
  for (const put of [7, [null], ['x'], Array(341).fill(hour(FERRY, TUESDAY, '09:00-10:00'))]) assert.equal((await change(put)).status, 400);
  assert.equal((await change([], 'all')).status, 400);
  assert.deepEqual(await schedule(h), ['2026-03-05 10:00-11:00 The Lamp Makers']);

  const done = await change([hour(FERRY, TUESDAY, '09:00-10:00', { mustSee: true }), hour(FERRY, '2026-03-05', '10:30-12:00')], [there.id]);
  assert.equal(done.status, 200);
  assert.deepEqual(done.body.blocks.map(({ mustSee }: Json) => mustSee), [true, false]);
  assert.deepEqual(await schedule(h), ['2026-03-03 09:00-10:00 Ferry Lane', '2026-03-05 10:30-12:00 Ferry Lane']);
});

test('changes are taken back one after the other, with what was locked in, and what did not change stays locked in', async (t) => {
  const h = await home(t, { checkPauseMs: 0 });
  await h.connect();
  const { id } = await h.block(LAMPS, TUESDAY, '09:00-10:00');
  await h.post('/api/lock-in', { from: TUESDAY, to: TUESDAY });
  const now = async () => (await h.get('/api/blocks')).body.blocks;
  await until(async () => (await now())[0].lock === 'locked');
  const before = await now();
  const undo = (answer: Json) => h.post('/api/undo', { undo: answer.body.undo });

  const copied = await h.post('/api/schedule', {
    put: [hour(LAMPS, TUESDAY, '09:00-10:00', { id }), hour(LAMPS, '2026-03-04', '09:00-10:00')],
  });
  assert.deepEqual((await now()).map(({ lock }: Json) => lock), ['locked', 'open']);
  const changed = await h.post('/api/blocks', hour(FERRY, TUESDAY, '12:00-13:00', { id }));
  const removed = await h.post('/api/blocks/remove', { id });
  // An older one could be in the way of what came after it.
  assert.equal((await undo(changed)).status, 409);
  for (const change of [removed, changed, copied]) assert.equal((await undo(change)).status, 200);
  assert.deepEqual(await now(), before);
  const again = await undo(copied);
  assert.equal(again.status, 409);
  assert.match(again.body.error, /cannot be undone any more/);

  await h.block(FERRY, '2026-03-04', '12:00-13:00');
  const day = await h.post('/api/copy-day', { from: '2026-03-04', to: [TUESDAY], replace: [id] });
  assert.equal((await now())[0].show, 'Ferry Lane');
  assert.equal((await undo(day)).status, 200);
  assert.deepEqual((await now())[0], before[0]);
});

test('a block that is on has an episode for as long as one can still begin in it', async (t) => {
  const h = await home(t);
  await h.connect();
  await h.block(LAMPS, MONDAY, '09:00-09:20');
  await h.block(LAMPS, TUESDAY, '09:00-09:20');
  h.at(`${MONDAY} 09:00`);
  h.later(1 / 60);
  assert.deepEqual(await episodes(h), ['1x1', '1x2']);
  h.at(`${MONDAY} 09:19`);
  assert.deepEqual(await episodes(h), ['1x1', '1x2']);
  // It begins, and after it the block is over.
  await h.event((await h.play()).playId, 'started');
  assert.deepEqual(await episodes(h), ['', '1x2']);
});

test('the hour that is skipped when the clocks go forward takes no block, nor a copy of one', async (t) => {
  const h = await home(t);
  const add = (start: string, end: string) => h.post('/api/blocks', { showId: LAMPS.id, date: '2026-03-08', start, end });
  for (const [start, end] of [['02:30', '02:50'], ['02:00', '03:00']] as const) {
    const answer = await add(start, end);
    assert.equal(answer.status, 400);
    assert.match(answer.body.error, /clocks go forward/);
  }
  assert.equal((await add('01:30', '02:50')).status, 200);
  await h.block(LAMPS, '2026-03-07', '02:00-03:00');
  await h.block(FERRY, '2026-03-07', '20:00-21:00');
  const { blocks } = (await h.get('/api/blocks?from=2026-03-08')).body;
  const copied = await h.post('/api/copy-day', { from: '2026-03-07', to: ['2026-03-08'], replace: blocks.map(({ id }: Json) => id) });
  assert.equal(copied.body.copied, 1);
  assert.deepEqual(await schedule(h, '2026-03-08'), ['2026-03-08 20:00-21:00 Ferry Lane']);
});

test('what is over stays for 8 weeks, to be copied, and then goes with the next thing that is saved', async (t) => {
  const h = await home(t);
  await h.block(LAMPS, MONDAY, '09:00-10:00');
  await h.block(FERRY, TUESDAY, '09:00-10:00');
  h.at('2026-04-27 08:00');
  await h.block(FERRY, '2026-04-27', '09:00-10:00');
  assert.equal((await schedule(h)).length, 3);
  h.at('2026-04-28 08:00');
  await h.beat(null);
  assert.deepEqual(await schedule(h), ['2026-03-03 09:00-10:00 Ferry Lane', '2026-04-27 09:00-10:00 Ferry Lane']);
});

test('a length the show site does not say is not made up: an hour is planned, until the TV played an episode', async (t) => {
  const h = await home(t);
  await h.connect();
  h.titles.show({ id: 'tt0000005', name: 'The Raincoat', year: '1971', runtime: '50S min', seasons: [9] });
  const minutes = async () => (await h.get('/api/show?id=tt0000005')).body.minutes;
  assert.equal(await minutes(), null);
  await h.block({ id: 'tt0000005' }, TUESDAY, '09:00-13:00');
  assert.deepEqual(await episodes(h), ['1x1 1x2 1x3 1x4']);

  h.at(`${TUESDAY} 09:00`);
  const play = await h.play();
  await h.event(play.playId, 'started', { durationMs: 0 });
  assert.equal(await minutes(), null);
  await h.event(play.playId, 'ended', { positionMs: 5_520_000, durationMs: 5_520_000 });
  assert.equal(await minutes(), 92);
  await h.block({ id: 'tt0000005' }, '2026-03-04', '09:00-13:00');
  assert.equal((await episodes(h, '2026-03-04'))[0]!.split(' ').length, 3);

  // What the site does say stays, whatever a copy is like; what was learned stays over a restart and a new list.
  await h.block(LAMPS, TUESDAY, '13:00-14:00');
  h.at(`${TUESDAY} 13:00`);
  await h.event((await h.play(play.playId)).playId, 'ended', { durationMs: 5_520_000 });
  assert.equal((await h.get(`/api/show?id=${LAMPS.id}`)).body.minutes, 22);
  await h.stopServer();
  h.edit((state) => (state.shows.tt0000005!.fetchedAt = 0));
  h.titles.asked.length = 0;
  await h.startServer();
  await until(() => h.titles.asked.includes('/meta/series/tt0000005.json'));
  assert.equal(await minutes(), 92);
});

test('an older state file, where 30 minutes can have been made up, asks for those shows anew', async (t) => {
  const h = await home(t);
  h.titles.show({ id: 'tt0000005', name: 'The Raincoat', year: '1971', runtime: '50S min', seasons: [9] });
  await h.block({ id: 'tt0000005' }, TUESDAY, '09:00-13:00');
  await h.block(LAMPS, TUESDAY, '13:00-14:00');
  await h.stopServer();
  h.edit((state) => {
    state.shows.tt0000005!.minutes = 30;
    for (const show of Object.values(state.shows)) delete (show as Partial<typeof show>).played;
  });
  h.titles.asked.length = 0;
  await h.startServer();
  await until(async () => (await h.get('/api/show?id=tt0000005')).body.minutes === null);
  assert.deepEqual(h.titles.asked, ['/meta/series/tt0000005.json']);
});
