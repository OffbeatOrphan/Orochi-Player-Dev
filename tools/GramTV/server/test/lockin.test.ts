// Lock In: the paced check of a schedule, through the page's routes, and what the TV then plays.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import { FERRY, GARDEN, HARBOR, home, LAMPS, number, until } from './harness/index.ts';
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
  assert.deepEqual(h.hub.surveyed, [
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
    isFull: false,
    checked: 8,
    total: 8,
    asks: null,
    newest: null,
    tried: 0,
    leftMs: null,
    pauseSeconds: 0,
    mostPauseSeconds: 3600,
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
  // It asks for no list, and so presses play for none.
  assert.deepEqual([h.hub.asked, h.hub.opened], [[], []]);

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
  assert.equal(h.hub.surveyed.length, 3);

  // The TV still tries, as an answer can be days old.
  h.hub.episode('tt0000002:1:2', 'plays');
  h.at(`${MONDAY} 09:00`);
  assert.equal(number(await h.play()), '1x2');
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

test('that there is something to play is remembered for good, so that a copied week costs only what is new', async (t) => {
  const h = await ready(t);
  h.hub.episode('tt0000002:1:4', 'empty');
  await h.block(FERRY, MONDAY, '09:00-10:00');
  await lockedIn(h);
  assert.equal(h.hub.surveyed.length, 3);
  await h.post('/api/copy-week', { from: MONDAY, to: ['2026-03-09'] });
  // A copy is not locked in, but what is known shows.
  assert.deepEqual(await blocks(h), ['locked 1x1 1x2 1x3', 'open 1x4? 1x1 1x2']);
  await lockedIn(h, '2026-03-09', '2026-03-15');
  assert.deepEqual(await blocks(h), ['locked 1x1 1x2 1x3', 'locked 1x1 1x2 1x3']);
  assert.equal(h.hub.surveyed.length, 4);

  h.at('2027-03-17 08:00');
  await h.block(FERRY, '2027-03-17', '09:00-10:00');
  await lockedIn(h, '2027-03-17', '2027-03-17');
  assert.equal(h.hub.surveyed.length, 4);
});

test('that there is nothing to play is remembered for good, also in a block that is not locked and by the TV', async (t) => {
  const h = await ready(t);
  h.hub.episode('tt0000001:1:1', 'empty');
  await h.block(LAMPS, MONDAY, '20:00-20:20');
  const open = await h.block(LAMPS, '2026-03-17', '09:00-09:20');
  await lockedIn(h, MONDAY, MONDAY);
  await h.post('/api/blocks/remove', { id: (await h.get('/api/blocks')).body.blocks[0].id });
  assert.deepEqual(await blocks(h), ['open 2x1']);
  h.hub.episode('tt0000001:1:1', 'plays');
  await h.restartServer();
  h.at('2026-03-17 08:00');
  assert.deepEqual(await blocks(h), ['open 2x1']);
  h.at('2026-03-17 09:00');
  const play = await h.play();
  assert.deepEqual([play.show, number(play), open.date], [LAMPS.name, '2x1', '2026-03-17']);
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

test('the TV goes first: Lock In stands still while its episode is prepared, until that one plays', async (t) => {
  const h = await ready(t);
  await h.block(LAMPS, MONDAY, '08:00-09:00');
  await h.block(FERRY, TUESDAY, '09:00-10:00');
  const open = h.hub.hold('tt0000002:1:1');
  await lockIn(h, TUESDAY, TUESDAY);
  await until(() => h.hub.surveyed.length === 1);
  const play = await h.play();
  assert.equal((await status(h)).standing, 'tv');
  open();
  assert.deepEqual([h.hub.surveyed, h.hub.asked], [['tt0000002:1:1'], ['tt0000001:1:1']]);
  await h.event(play.playId, 'started');
  await until(async () => !(await status(h)).running);
  h.later(1);
  assert.deepEqual(await blocks(h), ['open 1x2? 1x3?', 'locked 1x1 1x2 1x3']);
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

test('a show without anything to play is flagged too when its block just began', async (t) => {
  const h = await ready(t);
  for (const episode of [1, 2, 3, 4]) h.hub.episode(`tt0000002:1:${episode}`, 'empty');
  await h.block(FERRY, MONDAY, '09:00-09:20');
  h.at(`${MONDAY} 09:00`);
  h.later(1 / 60);
  await lockedIn(h);
  assert.deepEqual(await blocks(h), ['nothing']);
});

// Nothing, or cannot tell

const MILL = { id: 'tt0000005', name: 'Mill Road', year: '1979', seasons: [5, 3, 4] };

/** Every episode of a show has nothing to play but these, as `2:1`. */
function only(h: Home, { id, seasons }: { id: string; seasons: number[] }, ...plays: string[]): void {
  seasons.forEach((count, at) => {
    for (let episode = 1; episode <= count; episode++) {
      const number = `${at + 1}:${episode}`;
      h.hub.episode(`${id}:${number}`, plays.includes(number) ? 'plays' : 'empty');
    }
  });
}

/** The episodes of Mill Road that were asked for, as `1:1 1:2`. */
const askedOf = (h: Home) => h.hub.surveyed.map((episode) => episode.replace(`${MILL.id}:`, '')).join(' ');

test('a season whose first episode has nothing is passed over, a good one after 2 in a row, and it comes back to them later', async (t) => {
  const h = await ready(t);
  h.titles.show(MILL);
  only(h, MILL, '2:1', '3:1', '3:2', '3:3', '3:4');
  await h.block(MILL, TUESDAY, '09:00-11:55');
  await lockedIn(h);
  // In the second round nothing was found any more: that ends the search, and what was found is shown again.
  assert.equal(askedOf(h), '1:1 2:1 2:2 2:3 3:1 3:2 3:3 3:4 1:2');
  assert.deepEqual(await blocks(h), ['locked 2x1 3x1 3x2 3x3 3x4 2x1 3x1']);

  // A block after it goes on with what was found, and what had nothing is not asked for again.
  await h.block(MILL, WEDNESDAY, '09:00-10:00');
  assert.equal((await blocks(h))[1], 'open 3x2 3x3 3x4');
  h.at(`${TUESDAY} 12:00`);
  assert.equal((await blocks(h))[1], 'open 2x1 3x1 3x2');
});

test('a show whose seasons have nothing goes behind the others, and the page says what is looked for', async (t) => {
  const h = await ready(t);
  h.titles.show(MILL);
  only(h, MILL);
  await h.block(MILL, TUESDAY, '09:00-10:00');
  await h.block(FERRY, TUESDAY, '10:00-11:00');
  const open = h.hub.hold('tt0000002:1:1');
  await lockIn(h);
  await until(() => h.hub.surveyed.includes('tt0000002:1:1'));
  assert.equal(askedOf(h), '1:1 tt0000002:1:1');
  const { asks, newest, tried } = await status(h);
  assert.deepEqual(asks, { showId: FERRY.id, show: FERRY.name, season: 1, episode: 1 });
  assert.deepEqual(newest, { showId: MILL.id, show: MILL.name, season: 1, episode: 1, found: false });
  assert.equal(tried, 1);
  open();
  await until(async () => (await blocks(h))[1]!.startsWith('locked'));
  assert.ok(!askedOf(h).split(' tt0000002')[0]!.includes('2:1'), askedOf(h));
});

test('a block that is not locked jumps over the same episodes, on the page and on the TV', async (t) => {
  const h = await ready(t);
  h.titles.show(MILL);
  only(h, MILL, '2:1', '2:2', '2:3');
  const { id } = await h.block(MILL, MONDAY, '09:00-09:20');
  await lockedIn(h);
  assert.deepEqual(await blocks(h), ['locked 2x1']);
  await h.post('/api/blocks', { id, showId: MILL.id, date: MONDAY, start: '09:00', end: '10:00' });
  assert.deepEqual(await blocks(h), ['open 2x1 2x2? 2x3?']);
  h.at(`${MONDAY} 09:00`);
  assert.equal(number(await h.play()), '2x1');
});

test('a flagged block is looked at again by itself, after an hour and then once a day, 10 episodes each time', async (t) => {
  const h = await ready(t);
  const long = { ...MILL, seasons: [9, 9] };
  h.titles.show(long);
  only(h, long);
  await h.block(MILL, '2026-03-07', '20:00-20:20');
  const again = async () => (await h.get('/api/blocks')).body.blocks[0].looksAgain;
  const looked = async (when: string, next: object | null, asked: string) => {
    h.at(when);
    await until(async () => JSON.stringify(await again()) === JSON.stringify(next));
    assert.deepEqual(await blocks(h), ['nothing'], when);
    assert.equal(askedOf(h), asked, when);
  };
  await lockedIn(h);
  let asked = '1:1 2:1';
  await looked(`${MONDAY} 08:59`, { date: MONDAY, time: '09:00' }, asked);
  await h.restartServer();
  // First those it passed over.
  asked += ' 1:2 1:3 1:4 1:5 1:6 1:7 1:8 1:9 2:2 2:3';
  await looked(`${MONDAY} 09:00`, { date: TUESDAY, time: '09:00' }, asked);
  await looked(`${TUESDAY} 08:59`, { date: TUESDAY, time: '09:00' }, asked);
  // Then those whose answer is the oldest.
  asked += ' 1:1 1:2 1:3 2:1 2:4 2:5 2:6 2:7 2:8 2:9';
  await looked(`${TUESDAY} 09:00`, { date: WEDNESDAY, time: '09:00' }, asked);
  asked += ' 1:1 1:2 1:4 1:5 1:6 1:7 1:8 1:9 2:2 2:3';
  await looked(`${WEDNESDAY} 09:00`, { date: '2026-03-05', time: '09:00' }, asked);

  // Once the block is over nobody looks any more. The queue is in order, so a look would come before this check.
  h.at('2026-03-08 09:00');
  await h.restartServer();
  await h.post('/api/check', { showId: FERRY.id, season: 1, episode: 1 });
  assert.equal(askedOf(h), `${asked} ${FERRY.id}:1:1`);
});

test('when one flagged block turns out to have something, the search goes on as usual, and the other block has its look', async (t) => {
  const h = await ready(t);
  h.titles.show(MILL);
  only(h, MILL);
  await h.block(MILL, TUESDAY, '09:00-10:00');
  await h.block(MILL, WEDNESDAY, '09:00-09:20');
  await lockedIn(h);
  assert.deepEqual(await blocks(h), ['nothing', 'nothing']);
  only(h, MILL, '1:3', '3:3', '3:4');
  await lockedIn(h, TUESDAY, TUESDAY);
  assert.deepEqual(await blocks(h), ['locked 1x3 3x3 3x4', 'nothing']);
  h.at(`${MONDAY} 09:00`);
  await until(async () => (await blocks(h))[1] === 'locked 1x3');
});

test('a check can come to no answer: the others go on, it is asked again later, and it is never nothing', async (t) => {
  const h = await ready(t);
  for (const episode of [1, 2]) h.hub.episode(`${LAMPS.id}:1:${episode}`, 'endless');
  await h.block(LAMPS, TUESDAY, '09:00-10:00');
  await h.block(FERRY, TUESDAY, '10:30-10:50');
  await h.block(LAMPS, TUESDAY, '11:00-11:20');
  await lockIn(h);
  await until(async () => (await status(h)).standing === 'slow');
  // Which episode the last block has hangs on those of the first one.
  assert.deepEqual(await blocks(h), ['checking 1x1? 1x2? 1x3', 'locked 1x1', 'checking 2x1']);
  assert.deepEqual(h.hub.surveyed, ['tt0000001:1:1', 'tt0000001:1:2', 'tt0000001:1:3', 'tt0000002:1:1', 'tt0000001:2:1']);

  h.later(10);
  await until(() => h.hub.surveyed.length === 7);
  await until(async () => (await status(h)).standing === 'slow');
  for (const episode of [1, 2]) h.hub.episode(`${LAMPS.id}:1:${episode}`, 'plays');
  // Each time it waits twice as long. A new pace makes it look at once, and the queue is in order.
  h.later(19);
  await h.post('/api/lock-in/pace', { pauseSeconds: 0 });
  await h.post('/api/check', { showId: GARDEN.id, season: 1, episode: 1 });
  assert.equal(h.hub.surveyed.length, 8);
  h.later(1);
  await until(async () => !(await status(h)).running);
  assert.deepEqual(await blocks(h), ['locked 1x1 1x2 1x3', 'locked 1x1', 'locked 2x1']);
});

test('the TV ends a check that follows Pulse Hunt, and it is asked again once the episode plays', async (t) => {
  const h = await ready(t);
  h.hub.survey = 'off';
  await h.block(LAMPS, MONDAY, '08:00-09:00');
  await h.block(FERRY, TUESDAY, '09:00-09:20');
  h.hub.episode('tt0000002:1:1', 'endless');
  await lockIn(h, TUESDAY, TUESDAY);
  await until(() => h.hub.asked.length === 1);
  const play = await h.play();
  h.hub.episode('tt0000002:1:1', 'plays');
  await h.event(play.playId, 'started');
  await until(async () => !(await status(h)).running);
  assert.deepEqual(h.hub.asked, ['tt0000002:1:1', 'tt0000001:1:1', 'tt0000002:1:1']);
  assert.equal((await blocks(h))[1], 'locked 1x1');
});

// The Survey, and the full way without it

test('the Hub says when to ask again: not before that, also after another click on Lock In', async (t) => {
  const h = await ready(t);
  h.hub.episode('tt0000002:1:1', 'endless');
  h.hub.retryAfterS = 22 * 60;
  await h.block(FERRY, TUESDAY, '09:00-09:20');
  await lockIn(h);
  await until(async () => (await status(h)).standing === 'slow');
  h.hub.episode('tt0000002:1:1', 'plays');
  h.later(21);
  await lockIn(h);
  // The queue is in order, so a check of Lock In would come before this one.
  await h.post('/api/check', { showId: GARDEN.id, season: 1, episode: 1 });
  assert.deepEqual(h.hub.surveyed, ['tt0000002:1:1', 'tt0000004:1:1']);
  assert.deepEqual(await blocks(h), ['checking 1x1?']);
  h.later(1);
  await until(async () => !(await status(h)).running);
  assert.deepEqual(await blocks(h), ['locked 1x1']);
});

test('with the Survey switched off in the Hub a check presses play, and says so, until it is on again', async (t) => {
  const h = await ready(t);
  h.hub.survey = 'off';
  h.hub.episode('tt0000001:1:1', 'fails');
  await h.block(LAMPS, TUESDAY, '09:00-09:40');
  const open = h.hub.hold('tt0000001:2:1');
  await lockIn(h);
  await until(() => h.hub.asked.length === 2);
  assert.equal((await status(h)).isFull, true);
  h.hub.survey = 'on';
  open();
  await until(async () => !(await status(h)).running);
  // The first season has nothing at its beginning, so the second one has its turn, and then what is left of the first.
  assert.deepEqual(h.hub.asked, ['tt0000001:1:1', 'tt0000001:2:1']);
  assert.deepEqual(h.hub.surveyed, ['tt0000001:2:2', 'tt0000001:1:2', 'tt0000001:1:3']);
});

test('a Hub without the Survey needs an update: Lock In stands still, presses play for nothing, and goes on after it', async (t) => {
  const h = await ready(t);
  h.hub.survey = 'missing';
  await h.block(LAMPS, TUESDAY, '09:00-09:20');
  await lockIn(h);
  await until(async () => (await status(h)).standing === 'outdated');
  assert.equal((await h.post('/api/check', { showId: LAMPS.id, season: 1, episode: 1 })).body.state, 'outdated');
  assert.deepEqual([h.hub.asked, await blocks(h)], [[], ['checking 1x1?']]);
  // The install link itself is a good one.
  assert.equal((await h.get('/api/settings')).body.hub.problem, null);
  h.hub.manifest = 'refused';
  await until(async () => (await status(h)).standing === 'refused');
  h.hub.manifest = 'kaiju';
  h.hub.survey = 'on';
  await until(async () => !(await status(h)).running);
  assert.deepEqual(await blocks(h), ['locked 1x1']);
});

// How it goes on

test('a Lock In that is under way goes on after a restart', async (t) => {
  const h = await ready(t);
  await h.block(LAMPS, TUESDAY, '09:00-10:00');
  const open = h.hub.hold('tt0000001:1:2');
  await lockIn(h);
  await until(() => h.hub.surveyed.length === 2);
  await h.restartServer();
  await until(() => h.hub.surveyed.length === 3);
  open();
  await until(async () => !(await status(h)).running);
  assert.deepEqual(await blocks(h), ['locked 1x1 1x2 1x3']);
  assert.deepEqual(h.hub.surveyed, ['tt0000001:1:1', 'tt0000001:1:2', 'tt0000001:1:2', 'tt0000001:1:3']);
});

test('Lock In can be stopped: the check under way still counts, and what is not checked yet stays open', async (t) => {
  const h = await ready(t);
  await h.block(LAMPS, MONDAY, '09:00-09:40');
  await h.block(FERRY, TUESDAY, '09:00-10:00');
  const open = h.hub.hold('tt0000002:1:2');
  await lockIn(h);
  await until(() => h.hub.surveyed.length === 4);
  await h.post('/api/lock-in/stop', {});
  assert.equal((await status(h)).running, false);
  open();
  await until(async () => (await blocks(h)).join() === 'locked 1x1 1x2,open 1x1 1x2 1x3?');
  // The queue is in order, so another check of Lock In would come before this one.
  await h.post('/api/check', { showId: GARDEN.id, season: 1, episode: 1 });
  assert.deepEqual(h.hub.surveyed.slice(3), ['tt0000002:1:2', 'tt0000004:1:1']);
});

test('after every check there is a rest, and one twice as long when it found nothing', async (t) => {
  const h = await ready(t, { checkPauseMs: 300 });
  h.hub.episode(`${HARBOR.id}:1:2`, 'empty');
  await h.block(HARBOR, TUESDAY, '09:00-10:00');
  await lockedIn(h);
  const [first, second, third] = h.hub.surveyedAt as [number, number, number, number];
  assert.ok(second - first >= 299, `${second - first} ms after a video`);
  assert.ok(third - second >= 599, `${third - second} ms after nothing`);
});

test('the time that is left counts how long the checks took and the rests between them, 5 seconds until the page says otherwise', async (t) => {
  for (const [does, checked, leftMs] of [
    ['plays', 1, 3 * (60_000 + 5_000)],
    ['empty', 0, 4 * (60_000 + 10_000)],
  ] as const) {
    const show = { ...HARBOR, seasons: [4, 4] };
    const h = await home(t);
    await h.connect();
    h.titles.show(show);
    h.hub.episode(`${HARBOR.id}:1:1`, does);
    await h.block(HARBOR, TUESDAY, '09:00-10:20');
    const open = h.hub.hold(`${HARBOR.id}:1:1`);
    await lockIn(h);
    await until(() => h.hub.surveyed.length === 1);
    const before = await status(h);
    assert.deepEqual([before.pauseSeconds, before.leftMs], [5, null]);
    h.later(1);
    open();
    const { checked: done, total, leftMs: left } = await until(async () => {
      const now = await status(h);
      return now.leftMs !== null && now;
    });
    assert.deepEqual([done, total, left], [checked, 4, leftMs]);
  }
});

test('a new pace counts at once, also during a rest or a check', async (t) => {
  const h = await ready(t, { checkPauseMs: 3_600_000 });
  await h.block(LAMPS, TUESDAY, '09:00-09:40');
  await lockIn(h);
  await until(async () => (await status(h)).checked === 1);
  const open = h.hub.hold('tt0000001:1:2');
  await h.post('/api/lock-in/pace', { pauseSeconds: 0 });
  await until(() => h.hub.surveyed.length === 2);
  open();
  await until(async () => !(await status(h)).running);

  await h.post('/api/lock-in/pace', { pauseSeconds: 3600 });
  await h.block(FERRY, WEDNESDAY, '09:00-09:40');
  const openFerry = h.hub.hold('tt0000002:1:1');
  await lockIn(h);
  await until(() => h.hub.surveyed.length === 3);
  await h.post('/api/lock-in/pace', { pauseSeconds: 0 });
  openFerry();
  await until(async () => !(await status(h)).running);

  for (const bad of [-1, 'x', 1.5, 1e9, undefined]) {
    assert.equal((await h.post('/api/lock-in/pace', { pauseSeconds: bad })).status, 400);
  }
  assert.equal((await h.post('/api/lock-in/pace', { pauseSeconds: 7 })).status, 200);
  await h.restartServer();
  assert.equal((await status(h)).pauseSeconds, 7);
});
