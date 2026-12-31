// Locked blocks and what the TV does when a day does not go as planned.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import { FERRY, GARDEN, HARBOR, home, LAMPS, number, until } from './harness/index.ts';
import type { Home, Json } from './harness/index.ts';
import type { Settings } from '../src/store.ts';

const MONDAY = '2026-03-02';
const TUESDAY = '2026-03-03';
const MINUTE = 60_000;

const named = (play: Json) => `${play.show} ${number(play)}`;

async function ready(t: TestContext, settings: Partial<Settings> = {}): Promise<Home> {
  const h = await home(t, { checkPauseMs: 0, retryMs: 20, ...settings });
  h.at(`${MONDAY} 06:00`);
  await h.connect();
  return h;
}

const status = async (h: Home): Promise<Json> => (await h.get('/api/blocks')).body.lockIn;

async function lockedIn(h: Home): Promise<void> {
  assert.equal((await h.post('/api/lock-in', { from: MONDAY, to: TUESDAY })).status, 200);
  await until(async () => !(await status(h)).running);
}

/** The episodes of each block that are still to be shown. */
async function left(h: Home): Promise<string[]> {
  const { blocks } = (await h.get(`/api/blocks?from=${MONDAY}`)).body;
  return blocks.map(({ show, lock, episodes }: Json) =>
    [show, lock, ...episodes.filter(({ used }: Json) => !used).map(number)].join(' '),
  );
}

test('a morning catch-up takes a checked episode of the block that was missed', async (t) => {
  const h = await ready(t);
  h.hub.episode('tt0000002:1:1', 'empty');
  await h.block(FERRY, MONDAY, '07:00-08:00', { mustSee: true });
  await h.block(GARDEN, MONDAY, '09:00-12:00');
  await h.block(FERRY, TUESDAY, '07:00-07:40');
  await lockedIn(h);
  h.at(`${MONDAY} 10:00`);
  const first = await h.watch(null, true);
  assert.equal(named(first), 'Ferry Lane 1x2');
  assert.equal(named(await h.watch(first.playId)), 'Garden Hour 1x1');
  const [missed, , tomorrow] = await left(h);
  assert.equal(missed, 'Ferry Lane locked 1x3 1x4');
  assert.equal(tomorrow, 'Ferry Lane locked 1x2 1x3');
});

test('a fallback show never uses up the episodes of a locked block', async (t) => {
  const h = await ready(t);
  await h.comfort({ overnight: LAMPS, backup: FERRY });
  await h.block(HARBOR, MONDAY, '09:00-12:00');
  await h.block(LAMPS, MONDAY, '13:00-14:00');
  await h.block(FERRY, MONDAY, '14:00-15:00');
  await lockedIn(h);

  const night = await h.watch(null, true);
  assert.equal(named(night), 'The Lamp Makers 1x1');
  h.at(`${MONDAY} 09:00`);
  for (const episode of [1, 2, 3]) h.hub.episode(`${HARBOR.id}:1:${episode}`, 'fails');
  const backup = await h.watch(night.playId);
  assert.equal(named(backup), 'Ferry Lane 1x1');
  assert.deepEqual((await left(h)).slice(1), ['The Lamp Makers locked 1x1 1x2 1x3', 'Ferry Lane locked 1x1 1x2 1x3']);
  h.at(`${MONDAY} 13:00`);
  const lamps = await h.watch(backup.playId);
  assert.equal(named(lamps), 'The Lamp Makers 1x1');
  h.at(`${MONDAY} 14:00`);
  assert.equal(named(await h.watch(lamps.playId)), 'Ferry Lane 1x1');
});

test('a Fail in a locked block goes on to its next checked episode, and after 3 the next block still has its own', async (t) => {
  const h = await ready(t);
  await h.comfort({ backup: GARDEN });
  h.hub.episode(`${HARBOR.id}:1:2`, 'empty');
  await h.block(HARBOR, MONDAY, '09:00-10:00');
  await h.block(HARBOR, TUESDAY, '09:00-10:00');
  await lockedIn(h);
  assert.deepEqual(await left(h), ['Harbor Nights locked 1x1 1x3 1x4', 'Harbor Nights locked 1x5 1x6 1x7']);

  h.hub.episode(`${HARBOR.id}:1:1`, 'fails');
  h.at(`${MONDAY} 09:00`);
  const second = await h.play(null, true);
  assert.equal(named(second), 'Harbor Nights 1x3');
  await h.event(second.playId, 'failed', { reason: 'It stood still.' });
  const third = await h.play(second.playId);
  assert.equal(named(third), 'Harbor Nights 1x4');
  await h.event(third.playId, 'failed', { reason: 'It stood still.' });
  assert.equal((await h.play(third.playId)).show, 'Garden Hour');
  h.at(`${TUESDAY} 09:00`);
  assert.equal(named(await h.play(null, true)), 'Harbor Nights 1x5');
});

test('Lock In stands still from the moment the TV asks for its next episode, 9 minutes ahead, until that one plays', async (t) => {
  const h = await ready(t, { upNextMs: 5 * MINUTE });
  await h.block(LAMPS, MONDAY, '09:00-12:00');
  await h.block(HARBOR, TUESDAY, '09:00-12:00');
  h.at(`${MONDAY} 09:00`);
  const first = await h.play(null, true);
  await h.event(first.playId, 'started');
  h.later(18);
  const next = await h.play(first.playId, false, 9 * MINUTE);
  assert.equal(named(next), 'The Lamp Makers 1x2');

  const asked = h.hub.asked.length;
  assert.equal((await h.post('/api/lock-in', { from: TUESDAY, to: TUESDAY })).status, 200);
  h.later(4);
  await h.event(first.playId, 'ended');
  h.later(5);
  // Many times the pause between two checks, which is none here.
  await new Promise((done) => setTimeout(done, 200));
  const { running, standing, checked } = await status(h);
  assert.deepEqual({ running, standing, checked }, { running: true, standing: 'tv', checked: 0 });
  assert.equal(h.hub.asked.length, asked);

  await h.event(next.playId, 'started');
  await until(async () => !(await status(h)).running);
  assert.equal((await left(h))[1], 'Harbor Nights locked 1x1 1x2 1x3 1x4 1x5 1x6 1x7');
});

test('a restart of the server changes nothing about that: Lock In waits for the prepared or half prepared episode', async (t) => {
  for (const isReady of [true, false]) {
    const h = await ready(t);
    await h.block(LAMPS, MONDAY, '09:00-12:00');
    await h.block(HARBOR, TUESDAY, '09:00-09:20');
    h.at(`${MONDAY} 09:00`);
    const first = await h.watch(null, true);
    const open = h.hub.hold(`${LAMPS.id}:1:2`);
    if (isReady) open();
    await (isReady ? h.play(first.playId) : h.next(first.playId));
    await until(() => h.hub.asked.length === 2);
    assert.equal((await h.post('/api/lock-in', { from: TUESDAY, to: TUESDAY })).status, 200);
    await h.restartServer();
    await new Promise((done) => setTimeout(done, 200));
    assert.equal((await status(h)).standing, 'tv');
    assert.ok(!h.hub.asked.includes(`${HARBOR.id}:1:1`));
    open();
    const next = await h.play(first.playId);
    assert.equal(named(next), 'The Lamp Makers 1x2');
    await h.event(next.playId, 'started');
    await until(async () => !(await status(h)).running);
  }
});
