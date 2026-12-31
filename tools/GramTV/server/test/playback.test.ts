// What the TV plays when the day does not go as planned: catch-up, the safety net, Fails, a Hub that is away.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FERRY, GARDEN, HARBOR, home, LAMPS, number, until } from './harness/index.ts';
import type { Home, Json } from './harness/index.ts';

const MONDAY = '2026-03-02';
const TUESDAY = '2026-03-03';
const MINUTE = 60_000;

/** `The Lamp Makers 1x2` */
const named = (play: Json) => `${play.show} ${number(play)}`;

/** Every episode of a show does this from now on. */
function all(h: Home, show: { id: string; seasons: number[] }, does: Parameters<Home['hub']['episode']>[1]): void {
  show.seasons.forEach((count, at) => {
    for (let episode = 1; episode <= count; episode++) h.hub.episode(`${show.id}:${at + 1}:${episode}`, does);
  });
}

/** Harbor Nights and then Garden Hour are in the safety net. On Monday The Lamp Makers are on from 9:00 to 12:00. */
async function set(t: Parameters<typeof home>[0], settings: Parameters<typeof home>[1] = {}): Promise<Home> {
  const h = await home(t, settings);
  await h.connect();
  await h.safetyNet(HARBOR, GARDEN);
  await h.block(LAMPS, MONDAY, '09:00-12:00');
  return h;
}

// Morning catch-up

/** Monday has two blocks to see: Ferry Lane from 7:00 to 8:00 and The Lamp Makers from 8:00 to 9:00. Then come Garden Hour. */
async function morning(t: Parameters<typeof home>[0]): Promise<Home> {
  const h = await home(t);
  h.at(`${MONDAY} 06:00`);
  await h.connect();
  await h.safetyNet(HARBOR);
  await h.block(FERRY, MONDAY, '07:00-08:00', { mustSee: true });
  await h.block(LAMPS, MONDAY, '08:00-09:00', { mustSee: true });
  await h.block(GARDEN, MONDAY, '09:00-23:00');
  return h;
}

test('the first turn-on of a day after a missed Must-See block plays one episode of it, and then the clock counts', async (t) => {
  const h = await morning(t);
  h.at(`${MONDAY} 10:00`);
  const first = await h.watch(null, true);
  assert.equal(named(first), 'Ferry Lane 1x1');
  const second = await h.watch(first.playId);
  assert.equal(named(second), 'Garden Hour 1x1');
  // Off and on again: only the first time counts.
  assert.equal(named(await h.play(null, true)), 'Garden Hour 1x2');
});

test('what comes after the catch-up is chosen while the catch-up still plays', async (t) => {
  const h = await morning(t);
  h.at(`${MONDAY} 10:00`);
  const first = await h.play(null, true);
  await h.event(first.playId, 'started');
  assert.equal(named(await h.play(first.playId, false, 7 * MINUTE)), 'Garden Hour 1x1');
});

test('a Must-See block that played, or is still on, is not missed', async (t) => {
  const h = await morning(t);
  h.at(`${MONDAY} 07:30`);
  const ferry = await h.watch(null, true);
  assert.equal(named(ferry), 'Ferry Lane 1x1');

  const other = await morning(t);
  other.at(`${MONDAY} 07:59`);
  assert.equal(named(await other.play(null, true)), 'Ferry Lane 1x1');
  other.at(`${MONDAY} 10:00`);
  assert.equal(named(await other.play(null, true)), 'Garden Hour 1x1');
});

test('the last minute of a Must-See block is enough for its catch-up', async (t) => {
  const h = await morning(t);
  h.at(`${MONDAY} 07:59`);
  h.later(0.5);
  // The greeting takes a minute, and by then The Lamp Makers are on.
  const first = await h.play(null, true, MINUTE);
  assert.equal(named(first), 'Ferry Lane 1x1');
  await h.event(first.playId, 'started');
  h.later(25);
  assert.equal(named(await h.play(first.playId)), 'The Lamp Makers 1x1');
});

test('a TV left on past midnight was not turned on: its first wake after that counts', async (t) => {
  const h = await morning(t);
  h.at('2026-03-01 23:50');
  const late = await h.watch(null, true);
  assert.equal(named(late), 'Harbor Nights 1x1');
  h.at(`${MONDAY} 00:30`);
  const later = await h.watch(late.playId);
  assert.equal(named(later), 'Harbor Nights 1x2');
  h.at(`${MONDAY} 10:00`);
  assert.equal(named(await h.play(null, true)), 'Ferry Lane 1x1');
});

test('a TV that was on through the Must-See block without a wake has seen it', async (t) => {
  const h = await morning(t);
  h.at('2026-03-01 23:50');
  let play = await h.watch(null, true);
  h.at(`${MONDAY} 07:10`);
  play = await h.watch(play.playId);
  assert.equal(named(play), 'Ferry Lane 1x1');
  // Nothing for hours, and then many episodes: nobody forgot it.
  h.at(`${MONDAY} 10:30`);
  for (let count = 0; count < 25; count++) play = await h.watch(play.playId);
  assert.equal(play.show, 'Garden Hour');
  h.at(`${MONDAY} 20:00`);
  // Ferry Lane was on, The Lamp Makers were not.
  assert.equal(named(await h.play(null, true)), 'The Lamp Makers 1x1');
});

test('a moment in the night, before the first block of the day, leaves the catch-up for the morning', async (t) => {
  const h = await morning(t);
  h.at(`${MONDAY} 02:00`);
  assert.equal(named(await h.watch(null, true)), 'Harbor Nights 1x1');
  h.at(`${MONDAY} 10:00`);
  assert.equal(named(await h.play(null, true)), 'Ferry Lane 1x1');
});

test('a first turn-on before anything was missed is the only one of its day', async (t) => {
  const h = await morning(t);
  h.at(`${MONDAY} 07:05`);
  assert.equal(named(await h.watch(null, true)), 'Ferry Lane 1x1');
  h.at(`${MONDAY} 10:00`);
  assert.equal(named(await h.play(null, true)), 'Garden Hour 1x1');
});

test('the catch-up is still owed when the Hub was away, the server restarted or the TV went off before it began', async (t) => {
  const h = await morning(t);
  h.at(`${MONDAY} 10:00`);
  await h.hub.stop();
  assert.equal((await h.settled(null, true)).state, 'waiting');
  await h.restartServer();
  await h.hub.start();
  assert.equal(named(await h.play()), 'Ferry Lane 1x1');
  h.at(`${MONDAY} 11:00`);
  assert.equal(named(await h.play(null, true)), 'Ferry Lane 1x1');
  h.at(`${TUESDAY} 10:00`);
  assert.equal(named(await h.play(null, true)), 'Harbor Nights 1x1');
});

test('a catch-up that breaks is tried with the next episode, and after 3 Fails the clock counts', async (t) => {
  const h = await morning(t);
  h.at(`${MONDAY} 10:00`);
  const first = await h.play(null, true);
  await h.event(first.playId, 'started');
  await h.event(first.playId, 'failed');
  const second = await h.play(first.playId);
  assert.equal(named(second), 'Ferry Lane 1x2');
  await h.event(second.playId, 'failed');
  h.hub.episode('tt0000002:1:3', 'empty');
  assert.equal(named(await h.play(second.playId)), 'Garden Hour 1x1');
});

test('a catch-up whose block was taken off the schedule meanwhile is none any more', async (t) => {
  const h = await morning(t);
  h.at(`${MONDAY} 10:00`);
  await h.hub.stop();
  assert.equal((await h.settled(null, true)).state, 'waiting');
  await h.stopServer();
  h.edit((state) => (state.blocks = state.blocks.filter((block) => block.showId !== FERRY.id)));
  await h.startServer();
  await h.hub.start();
  assert.equal(named(await h.play()), 'Garden Hour 1x1');
});

// The safety net

test('when nothing is scheduled the shows of the safety net take turns, one episode each, also over a restart', async (t) => {
  const h = await set(t);
  const net = async () => (await h.get('/api/settings')).body.safetyNet.map(({ name }: Json) => name);
  const first = await h.watch(null, true);
  assert.equal(named(first), 'Harbor Nights 1x1');
  assert.deepEqual(await net(), ['Garden Hour', 'Harbor Nights']);
  await h.restartServer();
  const second = await h.watch(first.playId);
  assert.equal(named(second), 'Garden Hour 1x1');
  h.at(`${MONDAY} 09:00`);
  const lamps = await h.watch(second.playId);
  assert.equal(named(lamps), 'The Lamp Makers 1x1');
  h.at(`${MONDAY} 12:00`);
  const third = await h.watch(lamps.playId);
  assert.equal(named(third), 'Harbor Nights 1x2');
  // A new one has waited longest of all. Adding it twice changes nothing.
  await h.safetyNet(FERRY);
  assert.deepEqual(await net(), ['Ferry Lane', 'Garden Hour', 'Harbor Nights']);
  const fourth = await h.watch(third.playId);
  assert.equal(named(fourth), 'Ferry Lane 1x1');
  await h.safetyNet(FERRY);
  assert.deepEqual(await net(), ['Garden Hour', 'Harbor Nights', 'Ferry Lane']);
  await h.post('/api/safety-net', { showId: GARDEN.id, on: false });
  assert.equal(named(await h.watch(fourth.playId)), 'Harbor Nights 1x3');
});

test('after 3 Fails in a row the safety net has the rest of the block, and the show its next block again', async (t) => {
  const h = await set(t);
  await h.block(LAMPS, MONDAY, '14:00-15:00');
  h.at(`${MONDAY} 09:00`);
  for (const episode of ['1:1', '1:2', '1:3']) h.hub.episode(`${LAMPS.id}:${episode}`, 'fails');
  let play = await h.watch();
  assert.equal(named(play), 'Harbor Nights 1x1');
  h.later(60);
  play = await h.watch(play.playId);
  assert.equal(named(play), 'Garden Hour 1x1');
  h.at(`${MONDAY} 14:00`);
  assert.equal(named(await h.play(play.playId)), 'The Lamp Makers 2x1');
});

test('Fails the TV tells count the same, and an episode that plays through starts the row anew', async (t) => {
  const h = await set(t);
  h.at(`${MONDAY} 09:00`);
  let after = null;
  for (const does of ['failed', 'failed', 'ended', 'failed', 'failed'] as const) {
    const play: Json = await h.play(after);
    assert.equal(play.show, 'The Lamp Makers');
    await h.event(play.playId, 'started');
    await h.event(play.playId, does);
    after = play.playId;
  }
  const sixth = await h.play(after);
  assert.equal(named(sixth), 'The Lamp Makers 1x1');
  await h.event(sixth.playId, 'started');
  await h.event(sixth.playId, 'failed');
  assert.equal(named(await h.play(sixth.playId)), 'Harbor Nights 1x1');
});

test('3 Fails while the episode before still plays give the block up, also once that one ended well', async (t) => {
  const h = await set(t);
  h.at(`${MONDAY} 09:00`);
  const first = await h.play();
  await h.event(first.playId, 'started');
  for (const episode of ['1:2', '1:3', '2:1']) h.hub.episode(`${LAMPS.id}:${episode}`, 'fails');
  const second = await h.play(first.playId, false, 7 * MINUTE);
  assert.equal(named(second), 'Harbor Nights 1x1');
  await h.event(first.playId, 'ended');
  assert.equal((await h.play(first.playId)).playId, second.playId);
});

test('a show of the safety net that Fails gives its turn to the next one at once, and rests after 3 in a row', async (t) => {
  const h = await set(t);
  all(h, HARBOR, 'empty');
  let play = await h.watch(null, true);
  assert.equal(named(play), 'Garden Hour 1x1');
  for (const following of ['1x2', '1x3', '1x4']) {
    play = await h.watch(play.playId);
    assert.equal(named(play), `Garden Hour ${following}`);
  }
  // Harbor Nights was asked for at each of its turns, until it had to rest.
  assert.equal(h.hub.asked.filter((episode) => episode.startsWith(HARBOR.id)).length, 3);

  // One that breaks on the TV gives its turn away too.
  const other = await set(t);
  const harbor = await other.play(null, true);
  await other.event(harbor.playId, 'failed');
  const garden = await other.play(harbor.playId);
  assert.equal(named(garden), 'Garden Hour 1x1');
  await other.event(garden.playId, 'started');
  await other.event(garden.playId, 'failed');
  assert.equal(named(await other.play(garden.playId)), 'Harbor Nights 1x2');
});

test('when nothing plays at all the TV waits, the Hub has its rest, and it goes on once something plays', async (t) => {
  const h = await set(t);
  h.at(`${MONDAY} 09:00`);
  for (const show of [LAMPS, HARBOR, GARDEN]) all(h, show, 'fails');
  assert.equal((await h.settled()).state, 'waiting');
  assert.equal(h.hub.asked.length, 9);
  h.later(5);
  assert.equal((await h.settled()).state, 'waiting');
  assert.equal(h.hub.asked.length, 9);
  h.later(6);
  all(h, LAMPS, 'plays');
  // The safety net goes first, as the block was given up. Then its own show has another try.
  assert.equal(named(await h.play()), 'The Lamp Makers 2x1');
  assert.equal(h.hub.asked.length, 9 + 6 + 1);
});

test('the safety net takes only shows with episodes, and can be empty', async (t) => {
  const h = await home(t);
  const net = (body: object) => h.post('/api/safety-net', body);
  assert.equal((await net({ showId: 'tt9999999', on: true })).status, 404);
  assert.equal((await net({ showId: 7, on: true })).status, 400);
  assert.equal((await net({ showId: 7, on: false })).status, 400);
  assert.equal((await net({ showId: LAMPS.id })).status, 400);
  const answer = await net({ showId: LAMPS.id, on: true });
  assert.deepEqual(answer.body.safetyNet, [{ id: LAMPS.id, name: 'The Lamp Makers', year: '1974' }]);
  await h.restartServer();
  await h.connect();
  assert.equal((await h.play(null, true)).show, 'The Lamp Makers');
  for (let count = 0; count < 2; count++) assert.deepEqual((await net({ showId: LAMPS.id, on: false })).body.safetyNet, []);
  assert.equal((await h.settled()).state, 'waiting');
});

test('the two fallback shows of an older state file are the safety net, and what one of them plays goes on', async (t) => {
  const h = await set(t);
  const play = await h.play(null, true);
  await h.event(play.playId, 'started');
  await h.stopServer();
  h.edit((state: Json) => {
    delete state.safetyNet;
    state.comfort = { overnight: HARBOR.id, backup: GARDEN.id };
    state.playback.plays[0].why = 'overnight';
  });
  await h.startServer();
  const { safetyNet, comfort } = (await h.get('/api/settings')).body;
  assert.deepEqual([safetyNet.map(({ id }: Json) => id), comfort], [[HARBOR.id, GARDEN.id], undefined]);
  await h.beat(play.playId);
  assert.equal((await h.now()).play.why, 'safety-net');
  // Once it is the list, an empty one stays empty.
  for (const { id } of [HARBOR, GARDEN]) await h.post('/api/safety-net', { showId: id, on: false });
  await h.restartServer();
  assert.deepEqual((await h.get('/api/settings')).body.safetyNet, []);
});

// The Hub is away

test('a Hub that goes away while an episode plays is no Fail, and she gets the next one when it is back', async (t) => {
  const h = await set(t);
  h.at(`${MONDAY} 09:00`);
  let play = await h.play();
  // It happens again and again: never 3 Fails.
  for (const following of ['1x2', '1x3', '2x1', '2x2']) {
    await h.event(play.playId, 'started');
    await h.hub.stop();
    await h.event(play.playId, 'failed', { reason: 'the picture stood still' });
    for (let count = 0; count < 4; count++) assert.equal((await h.settled(play.playId)).state, 'waiting');
    h.later(20);
    await h.hub.start();
    play = await h.play(play.playId);
    assert.equal(named(play), `The Lamp Makers ${following}`);
  }
});

test('an episode that never began because the Hub went away is the next one still', async (t) => {
  const h = await set(t);
  h.at(`${MONDAY} 09:00`);
  const play = await h.play();
  await h.hub.stop();
  await h.event(play.playId, 'failed', { reason: 'no picture came' });
  assert.equal((await h.settled(play.playId)).state, 'waiting');
  await h.hub.start();
  const again = await h.play(play.playId);
  assert.equal(named(again), 'The Lamp Makers 1x1');
  assert.notEqual(again.playId, play.playId);
});

test('an hour without the Hub is no Fail, whatever the clock comes to meanwhile', async (t) => {
  const h = await set(t);
  await h.block(FERRY, MONDAY, '12:00-13:00');
  h.at(`${MONDAY} 11:30`);
  await h.hub.stop();
  for (let count = 0; count < 12; count++) {
    assert.equal((await h.settled()).state, 'waiting');
    h.later(5);
  }
  await h.hub.start();
  assert.equal(named(await h.play()), 'Ferry Lane 1x1');
});

test('one episode that silences the Hub does not hold the TV for ever', async (t) => {
  const h = await set(t);
  h.at(`${MONDAY} 09:00`);
  h.hub.episode(`${LAMPS.id}:1:1`, 'away');
  assert.equal(named(await h.play()), 'The Lamp Makers 1x2');
  assert.equal(h.hub.asked.filter((episode) => episode === `${LAMPS.id}:1:1`).length, 3);
});

test('an episode that silences the Hub each time the TV opens it does not come back for ever', async (t) => {
  const h = await set(t);
  h.at(`${MONDAY} 09:00`);
  const seen = [];
  let after = null;
  for (let count = 0; count < 4; count++) {
    const play: Json = await h.play(after);
    seen.push(number(play));
    await h.hub.stop();
    await h.event(play.playId, 'failed');
    await h.hub.start();
    after = play.playId;
  }
  assert.deepEqual(seen, ['1x1', '1x1', '1x1', '1x2']);
});

// The schedule changes, the TV is switched off, the app falls over

test('a block that is edited or deleted lets its episode end, and what was prepared after it is chosen anew', async (t) => {
  const h = await set(t);
  h.at(`${MONDAY} 09:00`);
  const first = await h.play();
  await h.event(first.playId, 'started');
  const second = await h.play(first.playId, false, 7 * MINUTE);
  assert.equal(named(second), 'The Lamp Makers 1x2');

  await h.stopServer();
  h.edit((state) => (state.blocks[0]!.showId = FERRY.id));
  h.edit((state) => (state.shows[FERRY.id] = { ...state.shows[LAMPS.id]!, name: 'Ferry Lane' }));
  await h.startServer();
  const edited = await h.play(first.playId, false, 6 * MINUTE);
  assert.equal(named(edited), 'Ferry Lane 1x1');

  await h.stopServer();
  h.edit((state) => (state.blocks = []));
  await h.startServer();
  await h.event(first.playId, 'ended');
  const last = await h.play(first.playId);
  assert.equal(named(last), 'Harbor Nights 1x1');
});

test('what was chosen for a moment stays chosen, whatever the clock says when the TV asks again', async (t) => {
  const h = await set(t);
  await h.block(FERRY, MONDAY, '12:00-13:00');
  h.at(`${MONDAY} 11:55`);
  const lamps = await h.play();
  await h.event(lamps.playId, 'started');
  const ferry = await h.play(lamps.playId, false, 6 * MINUTE);
  assert.equal(named(ferry), 'Ferry Lane 1x1');
  h.later(4);
  await h.event(lamps.playId, 'ended');
  // Without a break after all, a minute too early.
  assert.equal((await h.play(lamps.playId)).playId, ferry.playId);
});

test('switched on again, the TV gets what is on now, not what was prepared when it went off', async (t) => {
  const h = await set(t);
  await h.block(FERRY, MONDAY, '12:00-13:00');
  h.at(`${MONDAY} 11:58`);
  assert.equal(named(await h.play(null, true)), 'The Lamp Makers 1x1');
  h.later(3);
  assert.equal(named(await h.play(null, true)), 'Ferry Lane 1x1');
});

test('after a week asleep the TV plays what is on now', async (t) => {
  const h = await set(t);
  await h.block(LAMPS, '2026-03-09', '09:00-12:00');
  h.at(`${MONDAY} 09:00`);
  const play = await h.watch(null, true);
  await h.play(play.playId);
  h.at('2026-03-09 09:30');
  assert.equal(named(await h.play(null, true)), 'The Lamp Makers 1x2');
});

test('an episode that makes the TV app fall over again and again is a Fail', async (t) => {
  const h = await set(t);
  h.at(`${MONDAY} 09:00`);
  const plays = [];
  for (let count = 0; count < 4; count++) plays.push(await h.play(null, true));
  assert.deepEqual(plays.map(number), ['1x1', '1x1', '1x1', '1x2']);
  assert.equal(plays[2].playId, plays[0].playId);
});

test('a server that restarts in the middle of an episode goes on after it', async (t) => {
  const h = await set(t);
  h.at(`${MONDAY} 09:00`);
  const play = await h.play(null, true);
  await h.event(play.playId, 'started');
  await h.restartServer();
  await h.event(play.playId, 'ended');
  assert.equal(named(await h.play(play.playId)), 'The Lamp Makers 1x2');
  await until(() => h.hub.asked.length === 2);
});

test('a state file of an older GramTV goes on, with an episode that was prepared then', async (t) => {
  const h = await set(t);
  await h.stopServer();
  h.edit((state) => {
    const old = { showId: LAMPS.id, blockId: 'b', show: 'The Lamp Makers', season: 1, episode: 1, title: '', url: 'http://192.0.2.1/x', reason: null };
    const plays = [
      { ...old, playId: 'p1', after: null, status: 'started', at: 0 },
      { ...old, playId: 'p2', after: 'p1', status: 'ready', at: 0 },
    ];
    Object.assign(state, { playback: { plays, fails: { showId: LAMPS.id, blockId: 'b', count: 2, at: 0 } }, remote: undefined, words: undefined });
  });
  await h.startServer();
  h.at(`${MONDAY} 09:00`);
  await h.event('p1', 'failed');
  const play = await h.play('p1');
  assert.equal(named(play), 'The Lamp Makers 1x1');
  assert.notEqual(play.playId, 'p2');
  assert.equal((await h.now()).problems.length, 1);
});
