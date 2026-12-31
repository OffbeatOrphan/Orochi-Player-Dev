// Lock In: the paced check of a schedule, through the page's routes, and what the TV then plays.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import { FERRY, home, LAMPS, number, until } from './harness/index.ts';
import type { Home, Json } from './harness/index.ts';
import type { Settings } from '../src/store.ts';

const MONDAY = '2026-03-02';
const TUESDAY = '2026-03-03';
const WEDNESDAY = '2026-03-04';

/** A home with the Hub set up, that checks without a pause. */
async function ready(t: TestContext, settings: Partial<Settings> = {}): Promise<Home> {
  const h = await home(t, { checkPauseMs: 0, retryMs: 20, ...settings });
  await h.connect();
  return h;
}

const status = async (h: Home): Promise<Json> => (await h.get('/api/blocks')).body.lockIn;

/** Each block from Monday on, as `locked 1x1 1x2`. An episode that is not checked has a `?`. */
async function blocks(h: Home): Promise<string[]> {
  const { blocks } = (await h.get(`/api/blocks?from=${MONDAY}`)).body;
  return blocks.map(({ lock, episodes }: Json) =>
    [lock, ...episodes.map((episode: Json) => number(episode) + (episode.checked ? '' : '?'))].join(' '),
  );
}

async function lockIn(h: Home, from = MONDAY, to = '2026-03-08'): Promise<void> {
  const answer = await h.post('/api/lock-in', { from, to });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
}

async function lockedIn(h: Home, from = MONDAY, to = '2026-03-08'): Promise<void> {
  await lockIn(h, from, to);
  await until(async () => !(await status(h)).running);
}

test('Lock In checks every episode of the chosen dates, the soonest first and one at a time', async (t) => {
  const h = await ready(t);
  await h.block(LAMPS, WEDNESDAY, '09:00-09:40');
  await h.block(FERRY, TUESDAY, '23:00-00:15');
  await h.block(LAMPS, TUESDAY, '09:00-10:00');
  await h.block(FERRY, '2026-03-09', '09:00-10:00');
  h.hub.mostAtOnce = 0;
  await lockedIn(h);
  assert.deepEqual(h.hub.asked, [
    'tt0000001:1:1',
    'tt0000001:1:2',
    'tt0000001:1:3',
    'tt0000002:1:1',
    'tt0000002:1:2',
    'tt0000002:1:3',
    'tt0000001:2:1',
    'tt0000001:2:2',
  ]);
  assert.equal(h.hub.mostAtOnce, 1);
  assert.deepEqual(await blocks(h), ['locked 1x1 1x2 1x3', 'locked 1x1 1x2 1x3', 'locked 2x1 2x2', 'open 1x4? 1x1 1x2']);
  assert.deepEqual(await status(h), {
    running: false,
    standing: null,
    checked: 8,
    total: 8,
    leftMs: null,
    pauseSeconds: 0,
  });
});

test('an episode with nothing to play makes way for the next one, also in the blocks after it', async (t) => {
  const h = await ready(t);
  h.hub.episode('tt0000001:1:2', 'empty');
  h.hub.episode('tt0000001:2:1', 'never-plays');
  await h.block(LAMPS, MONDAY, '09:00-09:40');
  await h.block(LAMPS, TUESDAY, '09:00-09:40');
  await lockedIn(h);
  assert.deepEqual(await blocks(h), ['locked 1x1 1x3', 'locked 2x2 1x1']);

  h.at(`${MONDAY} 09:00`);
  const first = await h.watch();
  assert.equal(number(first), '1x1');
  assert.equal(number(await h.watch(first.playId)), '1x3');
});

test('a block is flagged only when its show has nothing at all to play', async (t) => {
  const h = await ready(t);
  for (const episode of [1, 2, 3, 4]) h.hub.episode(`tt0000002:1:${episode}`, 'empty');
  await h.block(FERRY, MONDAY, '09:00-10:00');
  await h.block(LAMPS, MONDAY, '10:00-10:20');
  await h.block(FERRY, TUESDAY, '09:00-10:00');
  await lockedIn(h);
  assert.deepEqual(await blocks(h), ['nothing', 'locked 1x1', 'nothing']);
  assert.equal(h.hub.asked.length, 5);

  // The TV still tries, as an answer can be days old.
  h.hub.episode('tt0000002:1:2', 'plays');
  h.at(`${MONDAY} 09:00`);
  assert.equal(number(await h.play()), '1x2');
});

test('after 10 empty answers in a row a show waits until the other shows are done', async (t) => {
  const h = await ready(t);
  const mill = { id: 'tt0000005', name: 'Mill Road', year: '1979', seasons: [12] };
  h.titles.show(mill);
  for (let episode = 1; episode <= 11; episode++) h.hub.episode(`${mill.id}:1:${episode}`, 'empty');
  await h.block(mill, MONDAY, '09:00-09:20');
  await h.block(LAMPS, TUESDAY, '09:00-09:20');
  await h.block(mill, WEDNESDAY, '09:00-09:20');
  await lockedIn(h);
  assert.deepEqual(h.hub.asked.slice(9), ['tt0000005:1:10', 'tt0000001:1:1', 'tt0000005:1:11', 'tt0000005:1:12']);
  assert.deepEqual(await blocks(h), ['locked 1x12', 'locked 1x1', 'locked 1x12']);
});

test('a flagged block is looked at again by itself after an hour, and then once a day until it is over', async (t) => {
  const h = await ready(t);
  for (const episode of [1, 2, 3, 4]) h.hub.episode(`tt0000002:1:${episode}`, 'empty');
  await h.block(FERRY, WEDNESDAY, '20:00-20:20');
  const again = async () => (await h.get('/api/blocks')).body.blocks[0].looksAgain;
  const asks = async (when: string, count: number) => {
    h.at(when);
    await until(() => h.hub.asked.length >= count);
    await until(async () => !(await status(h)).running);
    await new Promise((done) => setTimeout(done, 100));
    assert.equal(h.hub.asked.length, count, when);
    assert.deepEqual(await blocks(h), ['nothing'], when);
  };
  await lockedIn(h);
  await asks(`${MONDAY} 08:59`, 4);
  assert.deepEqual(await again(), { date: MONDAY, time: '09:00' });
  await h.restartServer();
  await asks(`${MONDAY} 09:00`, 8);
  assert.deepEqual(await again(), { date: TUESDAY, time: '09:00' });
  await asks(`${TUESDAY} 08:59`, 8);
  await asks(`${TUESDAY} 09:00`, 12);
  await asks(`${WEDNESDAY} 09:00`, 16);
  h.at('2026-03-05 09:00');
  await new Promise((done) => setTimeout(done, 100));
  assert.equal(h.hub.asked.length, 16);
});

test('a flagged block that turns out to have something is locked in without a click', async (t) => {
  const h = await ready(t);
  for (const episode of [1, 2, 3, 4]) h.hub.episode(`tt0000002:1:${episode}`, 'empty');
  await h.block(FERRY, TUESDAY, '09:00-09:20');
  await h.block(FERRY, WEDNESDAY, '09:00-09:20');
  await lockedIn(h);
  assert.deepEqual(await blocks(h), ['nothing', 'nothing']);
  for (const episode of [1, 2, 3, 4]) h.hub.episode(`tt0000002:1:${episode}`, 'plays');
  h.at(`${MONDAY} 09:00`);
  await until(async () => (await blocks(h)).join() === 'locked 1x1,locked 1x2');
  assert.equal((await h.get('/api/blocks')).body.blocks[0].looksAgain, null);
});

test('Lock In on a flagged block asks anew at once', async (t) => {
  const h = await ready(t);
  for (const episode of [1, 2, 3, 4]) h.hub.episode(`tt0000002:1:${episode}`, 'empty');
  await h.block(FERRY, TUESDAY, '09:00-09:20');
  await lockedIn(h);
  h.hub.episode('tt0000002:1:1', 'plays');
  await lockedIn(h);
  assert.deepEqual(await blocks(h), ['locked 1x1']);
});

test('the TV plays a locked block in its order, and then goes on with what follows', async (t) => {
  const h = await ready(t);
  await h.block(LAMPS, MONDAY, '09:00-10:00');
  await h.block(LAMPS, TUESDAY, '09:00-09:40');
  await h.block(LAMPS, TUESDAY, '20:00-21:00');
  await lockedIn(h);
  assert.deepEqual(await blocks(h), ['locked 1x1 1x2 1x3', 'locked 2x1 2x2', 'locked 1x1 1x2 1x3']);

  // The TV was off on Monday: Tuesday still shows what the page says.
  h.at(`${TUESDAY} 09:00`);
  const seen = [];
  let after = null;
  for (let count = 0; count < 3; count++) {
    const play = await h.watch(after);
    after = play.playId;
    seen.push(number(play));
  }
  // The third one was more than the block had. It is not shown again in the evening.
  assert.deepEqual(seen, ['2x1', '2x2', '1x1']);
  h.at(`${TUESDAY} 20:00`);
  const evening = await h.watch(after);
  assert.equal(number(evening), '1x2');
  assert.equal(number(await h.watch(evening.playId)), '1x3');
});

test('blocks that are not locked go on after those that are', async (t) => {
  const h = await ready(t);
  await h.block(FERRY, MONDAY, '09:00-09:40');
  await h.block(FERRY, TUESDAY, '09:00-09:20');
  await lockedIn(h, TUESDAY, TUESDAY);
  await h.block(FERRY, WEDNESDAY, '09:00-09:20');
  assert.deepEqual(await blocks(h), ['open 1x1? 1x2?', 'locked 1x3', 'open 1x4?']);
});

test('there is no limit for a day, and an old state file with one in it still loads', async (t) => {
  const h = await ready(t);
  await h.stopServer();
  h.edit((state: Json) => {
    state.settings.checksPerDay = 2;
    state.lockIn = { asked: [], checks: {}, spent: { date: MONDAY, count: 2 } };
  });
  await h.startServer();
  await h.block(LAMPS, TUESDAY, '09:00-10:20');
  await lockedIn(h);
  assert.deepEqual(await blocks(h), ['locked 1x1 1x2 1x3 2x1']);
});

test('while Codename: Kaiju is away nothing is flagged, and Lock In goes on once it is back', async (t) => {
  const h = await ready(t);
  await h.block(LAMPS, TUESDAY, '09:00-09:40');
  h.hub.episode('tt0000001:1:1', 'away');
  await lockIn(h);
  await until(async () => (await status(h)).standing === 'away');
  assert.deepEqual(await blocks(h), ['checking 1x1? 1x2?']);
  h.hub.episode('tt0000001:1:1', 'plays');
  await until(async () => !(await status(h)).running);
  assert.deepEqual(await blocks(h), ['locked 1x1 1x2']);
});

test('a Lock In that is under way goes on after a restart', async (t) => {
  const h = await ready(t);
  await h.block(LAMPS, TUESDAY, '09:00-10:00');
  h.hub.hold('tt0000001:1:2');
  await lockIn(h);
  await until(() => h.hub.asked.length === 2);
  await h.restartServer();
  await until(() => h.hub.asked.length === 3);
  h.hub.hold('tt0000001:1:2')();
  await h.restartServer();
  await until(async () => !(await status(h)).running);
  assert.deepEqual(await blocks(h), ['locked 1x1 1x2 1x3']);
  assert.equal(h.hub.asked.filter((episode) => episode === 'tt0000001:1:1').length, 1);
});

test('that there is something to play is kept for 14 days, so that a copied week costs only what is new', async (t) => {
  const h = await ready(t);
  h.hub.episode('tt0000002:1:4', 'empty');
  await h.block(FERRY, MONDAY, '09:00-10:00');
  await lockedIn(h);
  assert.equal(h.hub.asked.length, 3);
  await h.post('/api/copy-week', { from: MONDAY, to: ['2026-03-09'] });
  // A copy is not locked in, but what is known shows.
  assert.deepEqual(await blocks(h), ['locked 1x1 1x2 1x3', 'open 1x4? 1x1 1x2']);
  await lockedIn(h, '2026-03-09', '2026-03-15');
  assert.deepEqual(await blocks(h), ['locked 1x1 1x2 1x3', 'locked 1x1 1x2 1x3']);
  assert.equal(h.hub.asked.length, 4);

  h.at('2026-03-17 08:00');
  await h.block(FERRY, '2026-03-17', '09:00-10:00');
  await lockedIn(h, '2026-03-17', '2026-03-17');
  assert.equal(h.hub.asked.length, 7);
});

test('that there is nothing to play is believed for 1 day, also in a block that is not locked and by the TV', async (t) => {
  const h = await ready(t);
  h.hub.episode('tt0000001:1:1', 'empty');
  await h.block(LAMPS, MONDAY, '20:00-20:20');
  const open = await h.block(LAMPS, WEDNESDAY, '09:00-09:20');
  await lockedIn(h, MONDAY, MONDAY);
  await h.post('/api/blocks/remove', { id: (await h.get('/api/blocks')).body.blocks[0].id });
  assert.deepEqual(await blocks(h), ['open 1x2']);
  h.hub.episode('tt0000001:1:1', 'plays');
  h.at(`${TUESDAY} 07:59`);
  assert.deepEqual(await blocks(h), ['open 1x2']);
  h.at(`${TUESDAY} 08:00`);
  assert.deepEqual(await blocks(h), ['open 1x1?']);
  h.at(`${WEDNESDAY} 09:00`);
  const play = await h.play();
  assert.deepEqual([play.show, number(play), open.date], [LAMPS.name, '1x1', WEDNESDAY]);
});

test('an empty answer to the TV itself keeps an episode out of nothing but its turn', async (t) => {
  const h = await ready(t);
  h.hub.episode('tt0000002:1:1', 'empty');
  await h.block(FERRY, MONDAY, '09:00-12:00');
  h.at(`${MONDAY} 09:00`);
  let play = await h.watch();
  assert.equal(number(play), '1x2');
  h.hub.episode('tt0000002:1:1', 'plays');
  for (const episode of ['1x3', '1x4', '1x1']) {
    play = await h.watch(play.playId);
    assert.equal(number(play), episode);
  }
});

test('changing a locked block unlocks that one only', async (t) => {
  const h = await ready(t);
  const first = await h.block(LAMPS, MONDAY, '09:00-09:40');
  await h.block(LAMPS, TUESDAY, '09:00-09:40');
  await lockedIn(h);
  await h.post('/api/blocks', { id: first.id, showId: LAMPS.id, date: MONDAY, start: '09:00', end: '09:20' });
  assert.deepEqual(await blocks(h), ['open 1x1', 'locked 1x3 2x1']);
});

test('Lock In can be stopped: what is not checked yet stays open', async (t) => {
  const h = await ready(t);
  await h.block(LAMPS, MONDAY, '09:00-09:40');
  await h.block(FERRY, TUESDAY, '09:00-10:00');
  h.hub.hold('tt0000002:1:2');
  await lockIn(h);
  await until(() => h.hub.asked.length === 4);
  await h.post('/api/lock-in/stop', {});
  h.hub.hold('tt0000002:1:2')();
  assert.equal((await status(h)).running, false);
  assert.match((await blocks(h)).join(), /^locked 1x1 1x2,open 1x1 1x2\?? 1x3\?$/);
});

test('the TV goes first: Lock In stands still while its episode is prepared, until that one plays', async (t) => {
  const h = await ready(t);
  await h.block(LAMPS, MONDAY, '08:00-09:00');
  await h.block(FERRY, TUESDAY, '09:00-10:00');
  h.hub.hold('tt0000002:1:1');
  await lockIn(h, TUESDAY, TUESDAY);
  await until(() => h.hub.asked.length === 1);
  const play = await h.play();
  assert.equal((await status(h)).standing, 'tv');
  h.hub.hold('tt0000002:1:1')();
  assert.deepEqual(h.hub.asked, ['tt0000002:1:1', 'tt0000001:1:1']);
  await h.event(play.playId, 'started');
  await until(async () => !(await status(h)).running);
  h.later(1);
  assert.deepEqual(await blocks(h), ['open 1x2? 1x3?', 'locked 1x1 1x2 1x3']);
});

test('between two checks there is a pause, 10 seconds until the page says otherwise', async (t) => {
  const h = await home(t);
  await h.connect();
  await h.block(LAMPS, TUESDAY, '09:00-09:40');
  assert.equal((await status(h)).pauseSeconds, 10);
  await lockIn(h);
  await until(async () => (await status(h)).checked === 1);
  await new Promise((done) => setTimeout(done, 200));
  assert.equal(h.hub.asked.length, 1);
  assert.equal((await status(h)).leftMs, 10_000);
  await h.post('/api/lock-in/pace', { pauseSeconds: 0 });
  await until(async () => !(await status(h)).running);
  for (const bad of [-1, 'x', 1.5, 1e9, undefined]) {
    assert.equal((await h.post('/api/lock-in/pace', { pauseSeconds: bad })).status, 400);
  }
  assert.equal((await h.post('/api/lock-in/pace', { pauseSeconds: 5 })).status, 200);
  await h.restartServer();
  assert.equal((await status(h)).pauseSeconds, 5);
});

test('Lock In says so when it has nothing to do', async (t) => {
  const h = await home(t, { checkPauseMs: 0 });
  await h.block(LAMPS, TUESDAY, '09:00-09:40');
  assert.match((await h.post('/api/lock-in', { from: MONDAY, to: WEDNESDAY })).body.error, /install link/);
  await h.connect();
  assert.equal((await h.post('/api/lock-in', { from: 'x', to: WEDNESDAY })).status, 400);
  assert.match((await h.post('/api/lock-in', { from: WEDNESDAY, to: WEDNESDAY })).body.error, /Nothing/);
  await lockedIn(h);
  assert.match((await h.post('/api/lock-in', { from: MONDAY, to: WEDNESDAY })).body.error, /already/);
});
