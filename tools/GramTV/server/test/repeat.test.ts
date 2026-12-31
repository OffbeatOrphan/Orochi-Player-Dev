// "Repeat every week": the weeks to come fill themselves, four weeks ahead.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FERRY, GARDEN, HARBOR, home, LAMPS, until } from './harness/index.ts';
import type { Home, Json } from './harness/index.ts';

const MONDAY = '2026-03-02';

/** What is on from a date on, as `2026-03-03 09:00 Ferry Lane`. */
async function schedule(h: Home, from = MONDAY, to = '2027-01-01'): Promise<string[]> {
  const { blocks } = (await h.get(`/api/blocks?from=${from}&to=${to}`)).body;
  return blocks.map(({ date, start, show }: Json) => `${date} ${start} ${show}`);
}

const post = async (h: Home, path: string, body: object): Promise<Json> => {
  const answer = await h.post(path, body);
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  return answer.body;
};

const repeat = async (h: Home) => (await h.get('/api/blocks')).body.repeat;

test('while it is on, four weeks ahead are filled where they are free, and a new one with every week', async (t) => {
  const h = await home(t);
  await h.block(LAMPS, MONDAY, '09:00-10:00', { mustSee: true });
  await h.block(FERRY, '2026-03-04', '20:00-21:00');
  await h.block(GARDEN, '2026-03-11', '20:30-22:00');
  assert.equal(await repeat(h), null);
  await post(h, '/api/repeat', { on: true, from: '2026-03-04' });
  assert.deepEqual(await repeat(h), { until: '2026-04-05' });
  assert.deepEqual(await schedule(h, '2026-03-09'), [
    '2026-03-09 09:00 The Lamp Makers',
    '2026-03-11 20:30 Garden Hour',
    '2026-03-16 09:00 The Lamp Makers',
    '2026-03-18 20:00 Ferry Lane',
    '2026-03-23 09:00 The Lamp Makers',
    '2026-03-25 20:00 Ferry Lane',
    '2026-03-30 09:00 The Lamp Makers',
    '2026-04-01 20:00 Ferry Lane',
  ]);
  assert.equal((await h.get('/api/blocks?from=2026-03-30')).body.blocks[0].mustSee, true);

  h.at('2026-03-15 23:00');
  await h.restartServer();
  assert.equal((await schedule(h, '2026-04-06')).length, 2);
  // It goes on after the server was off for long, and nothing goes to a time that is over.
  h.at('2026-06-03 12:00');
  await h.restartServer();
  assert.deepEqual(await repeat(h), { until: '2026-07-05' });
  const june = await schedule(h, '2026-06-01', '2026-06-07');
  assert.deepEqual(june, ['2026-06-03 20:00 Ferry Lane']);

  // Off leaves what is there.
  const before = await schedule(h);
  await post(h, '/api/repeat', { on: false });
  assert.equal(await repeat(h), null);
  h.at('2026-06-20 12:00');
  await h.restartServer();
  assert.deepEqual(await schedule(h), before);
});

test('the week that repeats can come from the proposal, with the days that are over already', async (t) => {
  const h = await home(t);
  h.at('2026-03-05 08:00');
  await h.block(FERRY, '2026-03-06', '09:00-10:00');
  const blocks = [0, 4, 7].map((day) => ({ day, showId: FERRY.id, start: day === 7 ? '00:30' : '09:00', end: '10:00', mustSee: false }));
  await post(h, '/api/repeat', { on: true, from: MONDAY, blocks });
  assert.deepEqual(await schedule(h, '2026-03-09', '2026-03-16'), [
    '2026-03-09 09:00 Ferry Lane',
    '2026-03-13 09:00 Ferry Lane',
    '2026-03-16 00:30 Ferry Lane',
  ]);
  for (const bad of [
    { blocks: [{ ...blocks[0], day: 8 }] },
    { blocks: [{ ...blocks[0], start: '9' }] },
    { blocks: [{ ...blocks[0], showId: 'tt0000099' }] },
    { blocks: 'all' },
    { from: 'monday' },
    { on: 'yes' },
  ]) assert.ok([400, 404].includes((await h.post('/api/repeat', { on: true, from: MONDAY, blocks, ...bad })).status), JSON.stringify(bad));
  const empty = await h.post('/api/repeat', { on: true, from: '2026-08-03' });
  assert.equal(empty.status, 400);
});

test('a change counts for its week only, until it is said to count from now on', async (t) => {
  const h = await home(t);
  const lamps = await h.block(LAMPS, MONDAY, '09:00-10:00');
  await h.block(FERRY, MONDAY, '10:00-11:00');
  await post(h, '/api/repeat', { on: true, from: MONDAY });
  const week = async (monday: string) => (await schedule(h, monday, monday)).map((block) => block.slice(11));
  const usual = ['09:00 The Lamp Makers', '10:00 Ferry Lane'];

  // One week gets a show of its own, and stays so.
  const third = (await h.get('/api/blocks?from=2026-03-16&to=2026-03-16')).body.blocks;
  await post(h, '/api/schedule', { put: [{ id: third[1].id, showId: GARDEN.id, date: '2026-03-16', start: '10:00', end: '11:00' }] });
  assert.deepEqual(await week('2026-03-16'), ['09:00 The Lamp Makers', '10:00 Garden Hour']);
  assert.deepEqual(await week('2026-03-23'), usual);

  const before = await schedule(h);
  const second = (await h.get('/api/blocks?from=2026-03-09&to=2026-03-09')).body.blocks;
  const { undo } = await post(h, '/api/schedule', {
    put: [{ id: second[0].id, showId: HARBOR.id, date: '2026-03-09', start: '08:00', end: '09:30' }],
  });
  assert.deepEqual(await week('2026-03-23'), usual);
  const onward = await post(h, '/api/repeat/onward', { undo });
  assert.deepEqual(await week(MONDAY), usual);
  assert.deepEqual(await week('2026-03-09'), ['08:00 Harbor Nights', '10:00 Ferry Lane']);
  assert.deepEqual(await week('2026-03-16'), ['08:00 Harbor Nights', '10:00 Garden Hour']);
  assert.deepEqual(await week('2026-03-30'), ['08:00 Harbor Nights', '10:00 Ferry Lane']);
  h.at('2026-03-09 07:00');
  await h.restartServer();
  assert.deepEqual(await week('2026-04-06'), ['08:00 Harbor Nights', '10:00 Ferry Lane']);

  // After a restart nothing can be taken back.
  assert.equal((await h.post('/api/undo', { undo: onward.undo })).status, 409);
  assert.ok(before.length > 0 && lamps.id);
});

test('from now on is taken back with one Undo, as is the switch itself', async (t) => {
  const h = await home(t);
  const lamps = await h.block(LAMPS, MONDAY, '09:00-10:00');
  const alone = await schedule(h);
  const on = await post(h, '/api/repeat', { on: true, from: MONDAY });
  const before = await schedule(h);
  assert.equal(before.length, 5);
  const removed = await post(h, '/api/blocks/remove', { id: lamps.id });
  assert.equal((await h.post('/api/repeat/onward', { undo: on.undo })).status, 409);
  const onward = await post(h, '/api/repeat/onward', { undo: removed.undo });
  assert.deepEqual(await schedule(h), []);
  await post(h, '/api/undo', { undo: onward.undo });
  assert.deepEqual(await schedule(h), before);
  h.at('2026-03-09 07:00');
  await h.restartServer();
  assert.equal((await schedule(h, '2026-04-06')).length, 1);

  const off = await post(h, '/api/repeat', { on: false });
  assert.equal(await repeat(h), null);
  await post(h, '/api/undo', { undo: off.undo });
  assert.deepEqual(await repeat(h), { until: '2026-04-12' });
  assert.equal(alone.length, 1);
});

test('a show is taken off everywhere, for a week or for good, also where the week that repeats would bring it back', async (t) => {
  const h = await home(t);
  await h.block(FERRY, MONDAY, '09:00-10:00');
  await h.block(LAMPS, '2026-03-04', '09:00-10:00');
  await h.block(FERRY, '2026-03-05', '09:00-10:00');
  await post(h, '/api/repeat', { on: true, from: MONDAY });
  h.at('2026-03-03 08:00');
  const before = await schedule(h);
  const takeOff = (more: object) => post(h, '/api/schedule/remove-show', { showId: FERRY.id, from: MONDAY, ...more });

  const week = await takeOff({ to: '2026-03-08' });
  // What was on yesterday stays.
  assert.equal(week.removed, 1);
  assert.deepEqual(await schedule(h, MONDAY, '2026-03-08'), ['2026-03-02 09:00 Ferry Lane', '2026-03-04 09:00 The Lamp Makers']);
  assert.equal((await schedule(h)).length, before.length - 1);
  await post(h, '/api/undo', { undo: week.undo });
  assert.deepEqual(await schedule(h), before);

  await takeOff({});
  assert.deepEqual((await schedule(h, '2026-03-03')).filter((block) => block.includes('Ferry')), []);
  h.at('2026-03-10 08:00');
  await h.restartServer();
  assert.deepEqual(await schedule(h, '2026-04-06', '2026-04-12'), ['2026-04-08 09:00 The Lamp Makers']);

  // Without any other show nothing repeats any more, and Undo brings that back too.
  const last = await post(h, '/api/schedule/remove-show', { showId: LAMPS.id, from: '2026-03-10' });
  assert.equal(await repeat(h), null);
  await post(h, '/api/undo', { undo: last.undo });
  assert.deepEqual(await repeat(h), { until: '2026-04-12' });
  for (const bad of [{ showId: 'x' }, { from: 'today' }, { to: 'never' }]) {
    assert.equal((await h.post('/api/schedule/remove-show', { showId: LAMPS.id, from: MONDAY, ...bad })).status, 400);
  }
  assert.equal((await h.post('/api/schedule/remove-show', { showId: GARDEN.id, from: MONDAY })).status, 404);
});

test('the weeks are locked in by themselves, also what is changed from now on', async (t) => {
  const h = await home(t, { checkPauseMs: 0 });
  await h.connect();
  await h.block(LAMPS, MONDAY, '09:00-10:00');
  await post(h, '/api/repeat', { on: true, from: MONDAY });
  const locks = async (): Promise<string[]> => (await h.get('/api/blocks')).body.blocks.map(({ lock }: Json) => lock);
  await until(async () => (await locks()).join() === Array(5).fill('locked').join());
  const [first] = (await h.get('/api/blocks')).body.blocks;
  const { undo } = await post(h, '/api/schedule', { put: [{ id: first.id, showId: FERRY.id, date: MONDAY, start: '09:00', end: '10:00' }] });
  await post(h, '/api/repeat/onward', { undo });
  await until(async () => (await locks()).join() === Array(5).fill('locked').join());
  assert.ok((await schedule(h)).every((block) => block.endsWith('Ferry Lane')));
});
