// The show page: starting episode, skipped seasons, picked episode for one slot, seen dates and show descriptions.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FERRY, home, LAMPS, number, until } from './harness/index.ts';
import type { Home, Json } from './harness/index.ts';

const MONDAY = '2026-03-02';
const TUESDAY = '2026-03-03';

async function episodes(h: Home, from = MONDAY): Promise<string[]> {
  const { blocks } = (await h.get(`/api/blocks?from=${from}`)).body;
  return blocks.map((block: Json) => block.episodes.map(number).join(' '));
}

test('GET /api/show returns skipped, seen, checks, and optional about descriptions with offline fallback', async (t) => {
  const h = await home(t, { checkPauseMs: 0 });
  await h.connect();
  const block = await h.block(LAMPS, MONDAY, '09:00-10:00');

  // Lock In checks episodes and records results.
  await h.post('/api/lock-in', { from: MONDAY, to: MONDAY });
  await until(async () => (await h.get(`/api/blocks?from=${MONDAY}`)).body.blocks[0].lock === 'locked');

  // Playing an episode records its seen date.
  h.at(`${MONDAY} 09:00`);
  const play = await h.play();
  await h.event(play.playId, 'started');

  const withAbout = await h.get(`/api/show?id=${LAMPS.id}&about=1`);
  assert.equal(withAbout.status, 200);
  assert.equal(withAbout.body.about.text, 'The story of The Lamp Makers.');
  assert.equal(withAbout.body.about.episodes['1:1'].text, 'About The Lamp Makers 1x1.');
  assert.equal(withAbout.body.about.episodes['1:1'].date, '1990-01-15');
  assert.equal(withAbout.body.seen['1:1'], MONDAY);
  assert.equal(withAbout.body.checks['1:1'], true);
  assert.deepEqual(withAbout.body.skipped, []);
  assert.equal(block.showId, LAMPS.id);

  // If the show site is away, opening a stored show's page still works with empty descriptions.
  h.titles.away = true;
  await h.restartServer();
  const offline = await h.get(`/api/show?id=${LAMPS.id}&about=1`);
  assert.equal(offline.status, 200);
  assert.deepEqual(offline.body.about, { text: '', episodes: {} });
  assert.equal(offline.body.seen['1:1'], MONDAY);
});

test('POST /api/show/start sets the next episode, unlocks future blocks, and drops stale prepared Play', async (t) => {
  const h = await home(t, { checkPauseMs: 0 });
  await h.connect();
  await h.block(LAMPS, TUESDAY, '09:00-10:00');
  await h.post('/api/lock-in', { from: TUESDAY, to: TUESDAY });
  await until(async () => (await h.get(`/api/blocks?from=${TUESDAY}`)).body.blocks[0].lock === 'locked');

  // Prepare an episode for Tuesday 9:00 (1x1) without starting it.
  h.at(`${TUESDAY} 09:00`);
  const prepared = await h.play(null, false);
  assert.equal(number(prepared), '1x1');

  // Jump ahead to Season 2, Episode 1 (automatically skips earlier Season 1).
  const moved = await h.post('/api/show/start', { showId: LAMPS.id, season: 2, episode: 1 });
  assert.equal(moved.status, 200);
  assert.deepEqual(moved.body.next, { season: 2, episode: 1 });
  assert.deepEqual(moved.body.skipped, [1]);

  // Future block is unlocked and immediately plans from 2x1 (skipping season 1), while remembered checks stay.
  const { blocks } = (await h.get(`/api/blocks?from=${TUESDAY}`)).body;
  assert.equal(blocks[0].lock, 'open');
  assert.deepEqual(await episodes(h), ['2x1 2x2 2x1']);
  assert.equal((await h.get(`/api/show?id=${LAMPS.id}`)).body.checks['1:1'], true);

  // Stale prepared 1x1 was dropped, so TV now prepares 2x1.
  const next = await h.play(null, false);
  assert.equal(number(next), '2x1');

  // Bad inputs are refused.
  assert.equal((await h.post('/api/show/start', { showId: LAMPS.id, season: 9, episode: 1 })).status, 404);
  assert.equal((await h.post('/api/show/start', { showId: LAMPS.id, season: 0, episode: 1 })).status, 400);
});

test('POST /api/show/skip excludes skipped seasons from schedule, Lock In, and playback, and survives restart', async (t) => {
  const h = await home(t, { checkPauseMs: 0 });
  await h.connect();
  await h.block(LAMPS, TUESDAY, '09:00-10:00');
  // LAMPS has season 1 (3 episodes) and season 2 (2 episodes).
  assert.deepEqual(await episodes(h), ['1x1 1x2 1x3']);

  // Cannot skip every season.
  const tooMany = await h.post('/api/show/skip', { showId: LAMPS.id, skipped: [1, 2] });
  assert.equal(tooMany.status, 400);
  assert.match(tooMany.body.error, /at least one season/i);

  // Skip season 1.
  const skipped = await h.post('/api/show/skip', { showId: LAMPS.id, skipped: [1] });
  assert.equal(skipped.status, 200);
  assert.deepEqual(skipped.body.skipped, [1]);
  assert.deepEqual(skipped.body.next, { season: 2, episode: 1 });
  assert.deepEqual(await episodes(h), ['2x1 2x2 2x1']);

  // Starting in a skipped season unskips that season and starts right there.
  const unskipped = await h.post('/api/show/start', { showId: LAMPS.id, season: 1, episode: 2 });
  assert.equal(unskipped.status, 200);
  assert.deepEqual(unskipped.body.skipped, []);
  assert.deepEqual(unskipped.body.next, { season: 1, episode: 2 });
  // Skip season 1 again to verify playback and restart.
  await h.post('/api/show/skip', { showId: LAMPS.id, skipped: [1] });

  // Playback and restart respect skipped seasons.
  await h.restartServer();
  assert.deepEqual((await h.get(`/api/show?id=${LAMPS.id}`)).body.skipped, [1]);
  h.at(`${TUESDAY} 09:00`);
  const first = await h.play();
  assert.equal(number(first), '2x1');
  await h.event(first.playId, 'started');
  await h.event(first.playId, 'ended');
  const second = await h.play(first.playId);
  assert.equal(number(second), '2x2');
  await h.event(second.playId, 'started');
  await h.event(second.playId, 'ended');
  // Wraps back to season 2 episode 1, skipping season 1.
  const third = await h.play(second.playId);
  assert.equal(number(third), '2x1');
});

test('POST /api/blocks/pick plays one episode first without advancing the show, supports Undo, and does not copy', async (t) => {
  const h = await home(t, { checkPauseMs: 0 });
  await h.connect();
  const block = await h.block(LAMPS, TUESDAY, '09:00-10:00');
  await h.block(LAMPS, '2026-03-04', '09:00-09:30');

  // Even when season 1 is skipped, an explicit pick from season 1 plays for that one slot.
  await h.post('/api/show/skip', { showId: LAMPS.id, skipped: [1] });
  const picked = await h.post('/api/blocks/pick', { id: block.id, season: 1, episode: 3 });
  assert.equal(picked.status, 200);
  assert.deepEqual(picked.body.block.pick, { season: 1, episode: 3, used: false });
  assert.equal(picked.body.block.episodes[0].picked, true);
  assert.deepEqual(await episodes(h), ['1x3 2x1 2x2', '2x1 2x2']);

  // Copying Tuesday to Thursday drops the one-off pick.
  await h.post('/api/copy-day', { from: TUESDAY, to: ['2026-03-05'] });
  const thursday = (await h.get('/api/blocks?from=2026-03-05&to=2026-03-05')).body.blocks[0];
  assert.equal(thursday.pick, undefined);

  // Moving the block keeps its pick.
  const moved = await h.post('/api/blocks', { id: block.id, showId: LAMPS.id, date: TUESDAY, start: '10:00', end: '11:00' });
  assert.deepEqual(moved.body.block.pick, { season: 1, episode: 3, used: false });

  // Changing the show on the block drops its pick.
  const swapped = await h.post('/api/blocks', { id: block.id, showId: FERRY.id, date: TUESDAY, start: '10:00', end: '11:00' });
  assert.equal(swapped.body.block.pick, undefined);
  await h.post('/api/undo', { undo: swapped.body.undo });

  // Playback plays the picked 1x3 first, then normal 2x1 (show pointer stayed at 2x1).
  h.at(`${TUESDAY} 10:00`);
  const first = await h.play();
  assert.equal(number(first), '1x3');
  await h.event(first.playId, 'started');
  await h.event(first.playId, 'ended');
  const second = await h.play(first.playId);
  assert.equal(number(second), '2x1');

  // Clearing a pick on another block and undoing works.
  const wed = (await h.get('/api/blocks?from=2026-03-04&to=2026-03-04')).body.blocks[0];
  const wedPick = await h.post('/api/blocks/pick', { id: wed.id, season: 2, episode: 2 });
  assert.equal(wedPick.body.block.episodes[0].episode, 2);
  const cleared = await h.post('/api/blocks/pick', { id: wed.id, season: null, episode: null });
  assert.equal(cleared.body.block.pick, undefined);
  await h.post('/api/undo', { undo: cleared.body.undo });
  assert.deepEqual((await h.get('/api/blocks?from=2026-03-04&to=2026-03-04')).body.blocks[0].pick, { season: 2, episode: 2, used: false });
});

test('review regressions: undo drops prepared pick, used pick is hidden, first start has undo, failed check does not block start/pick, remove show from Your shows with undo', async (t) => {
  const h = await home(t, { checkPauseMs: 0 });
  await h.connect();
  const block = await h.block(LAMPS, TUESDAY, '09:00-10:00');

  // First-time Start here returns previous pointer (1x1) and previousSkipped ([]) so Undo is always available.
  const firstStart = await h.post('/api/show/start', { showId: LAMPS.id, season: 2, episode: 1 });
  assert.equal(firstStart.status, 200);
  assert.deepEqual(firstStart.body.previous, { season: 1, episode: 1 });
  assert.deepEqual(firstStart.body.previousSkipped, []);
  assert.deepEqual(firstStart.body.skipped, [1]);
  await h.post('/api/show/skip', { showId: LAMPS.id, skipped: firstStart.body.previousSkipped });
  await h.post('/api/show/start', { showId: LAMPS.id, ...firstStart.body.previous, skipEarlier: false });

  // Validation rejects bad season/skipped before calling Cinemeta.
  h.titles.asked.length = 0;
  assert.equal((await h.post('/api/show/start', { showId: 'tt9999999', season: 0, episode: 1 })).status, 400);
  assert.equal((await h.post('/api/show/skip', { showId: 'tt9999999', skipped: ['bad'] })).status, 400);
  assert.deepEqual(h.titles.asked, []);

  // Even after a failed Check, Start here and Pick still work and clear the old negative check.
  h.hub.episode(`${LAMPS.id}:1:2`, 'empty');
  assert.equal((await h.post('/api/check', { showId: LAMPS.id, season: 1, episode: 2 })).body.state, 'nothing');
  const startAfterFail = await h.post('/api/show/start', { showId: LAMPS.id, season: 1, episode: 2 });
  assert.equal(startAfterFail.status, 200);
  assert.deepEqual(startAfterFail.body.next, { season: 1, episode: 2 });
  assert.equal((await h.get(`/api/show?id=${LAMPS.id}`)).body.checks['1:2'], undefined);
  await h.post('/api/show/start', { showId: LAMPS.id, season: 1, episode: 1, skipEarlier: false });

  h.hub.episode(`${LAMPS.id}:1:2`, 'empty');
  assert.equal((await h.post('/api/check', { showId: LAMPS.id, season: 1, episode: 2 })).body.state, 'nothing');
  const pickAfterFail = await h.post('/api/blocks/pick', { id: block.id, season: 1, episode: 2 });
  assert.equal(pickAfterFail.status, 200);
  assert.equal((await h.get(`/api/show?id=${LAMPS.id}`)).body.checks['1:2'], undefined);
  await h.post('/api/undo', { undo: pickAfterFail.body.undo });

  // Undoing a pick drops a stale prepared Play so the TV plays normal 1x1 instead of undone 2x2.
  const picked = await h.post('/api/blocks/pick', { id: block.id, season: 2, episode: 2 });
  h.at(`${TUESDAY} 09:00`);
  const prepared = await h.play(null, false);
  assert.equal(number(prepared), '2x2');
  assert.equal((await h.post('/api/undo', { undo: picked.body.undo })).status, 200);
  const afterUndo = await h.play(null, false);
  assert.equal(number(afterUndo), '1x1');

  // Once a picked episode starts playing, GET /api/blocks no longer shows pick as active.
  await h.post('/api/blocks/pick', { id: block.id, season: 2, episode: 2 });
  const pickedPlay = await h.play(null, false);
  assert.equal(number(pickedPlay), '2x2');
  await h.event(pickedPlay.playId, 'started');
  const afterStart = (await h.get(`/api/blocks?from=${TUESDAY}&to=${TUESDAY}`)).body.blocks[0];
  assert.equal(afterStart.pick, undefined);

  // Removing a show from Your shows drops it from shows, blocks, and safety net, and Undo restores all of them.
  await h.safetyNet(LAMPS);
  const removed = await h.post('/api/shows/remove', { showId: LAMPS.id });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.removedBlocks, 1);
  assert.deepEqual((await h.get('/api/blocks')).body.shows, []);
  assert.deepEqual((await h.get('/api/blocks')).body.blocks, []);
  assert.deepEqual((await h.get('/api/settings')).body.safetyNet, []);
  assert.equal((await h.post('/api/undo', { undo: removed.body.undo })).status, 200);
  assert.equal((await h.get('/api/blocks')).body.shows.length, 1);
  assert.equal((await h.get('/api/blocks')).body.blocks.length, 1);
  assert.equal((await h.get('/api/settings')).body.safetyNet.length, 1);
});
