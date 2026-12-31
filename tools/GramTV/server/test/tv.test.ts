import assert from 'node:assert/strict';
import { chmodSync } from 'node:fs';
import { test } from 'node:test';

import { FERRY, home, LAMPS, number, until } from './harness/index.ts';
import type { Home } from './harness/index.ts';

const MONDAY = '2026-03-02';

/** The Hub is set up, The Lamp Makers are on from 9:00 to 12:00 on Monday, and it is 9:10. */
async function onAir(h: Home): Promise<void> {
  await h.connect();
  await h.block(LAMPS, MONDAY, '09:00-12:00');
  h.at(`${MONDAY} 09:10`);
}

test('the TV gets the first episode of the block that is on, with the subtitle settings', async (t) => {
  const h = await home(t);
  await onAir(h);
  const first = await h.next(null, true);
  assert.equal(first.state, 'preparing');
  assert.equal(first.show, 'The Lamp Makers');
  assert.ok(first.retryMs > 0);

  const ready = await h.settled();
  assert.deepEqual(ready, {
    state: 'ready',
    play: {
      playId: ready.play.playId,
      show: 'The Lamp Makers',
      season: 1,
      episode: 1,
      title: 'The Lamp Makers 1x1',
      url: h.hub.video('tt0000001:1:1'),
      subtitle: null,
    },
    settings: {
      subtitles: { on: true, language: 'en', preferHearingImpaired: true },
      prepareMs: 240_000,
      prewarmMs: 20_000,
      upNextMs: 180_000,
      welcomeMs: 60_000,
      card: { greeting: 'Good morning!', signature: '' },
      stallMs: 20_000,
      retryMs: 15_000,
      heartbeatMs: 5_000,
    },
  });
});

test('asking again gives the same Play until it has started, also after a restart', async (t) => {
  const h = await home(t);
  await onAir(h);
  const play = await h.play();
  assert.deepEqual(await h.play(), play);
  await h.restartServer();
  assert.deepEqual((await h.next()).play, play);
  assert.deepEqual(h.hub.asked, ['tt0000001:1:1']);

  await h.event(play.playId, 'started');
  await h.restartServer();
  assert.equal(number(await h.play(play.playId)), '1x2');
});

test('a server that restarts while it prepares an episode prepares it anew', async (t) => {
  const h = await home(t);
  await onAir(h);
  const open = h.hub.hold('tt0000001:1:1');
  await h.next();
  await until(() => h.hub.asked.length === 1);
  await h.restartServer();
  open();
  assert.equal(number(await h.play()), '1x1');
});

test('a show goes from its first episode to its last and starts again', async (t) => {
  const h = await home(t);
  await onAir(h);
  const seen = [];
  let after = null;
  for (let count = 0; count < 6; count++) {
    const play = await h.watch(after);
    after = play.playId;
    seen.push(number(play));
  }
  assert.deepEqual(seen, ['1x1', '1x2', '1x3', '2x1', '2x2', '1x1']);
});

test('a show goes on where it stopped when its next block comes', async (t) => {
  const h = await home(t);
  await onAir(h);
  await h.block(LAMPS, '2026-03-03', '09:00-10:00');
  await h.watch();
  h.at('2026-03-03 09:00');
  assert.equal(number(await h.play()), '1x2');
  assert.deepEqual((await h.get('/api/show?id=tt0000001')).body.next, { season: 1, episode: 2 });
});

test('asking for what follows a Play means that it had its turn, even when its start was never told', async (t) => {
  const h = await home(t);
  await onAir(h);
  const play = await h.play();
  assert.equal(number(await h.play(play.playId)), '1x2');
});

test('the next block follows once its time has come, also when the TV asks well before', async (t) => {
  const h = await home(t);
  await onAir(h);
  await h.block(FERRY, MONDAY, '12:00-13:00');
  h.at(`${MONDAY} 11:50`);
  const lamps = await h.play();
  await h.event(lamps.playId, 'started');
  h.at(`${MONDAY} 11:54`);
  const ferry = await h.play(lamps.playId, false, 7 * 60_000);
  assert.equal(ferry.show, 'Ferry Lane');
  await h.event(lamps.playId, 'ended');
  await h.event(ferry.playId, 'started');
  h.at(`${MONDAY} 13:00`);
  assert.equal((await h.settled(ferry.playId)).state, 'waiting');
});

test('without a link, or without a block, the TV waits', async (t) => {
  const h = await home(t);
  await h.block(LAMPS, MONDAY, '09:00-12:00');
  h.at(`${MONDAY} 09:00`);
  const unset = await h.next(null, true);
  assert.equal(unset.state, 'waiting');
  assert.equal(unset.retryMs, 15_000);
  assert.equal(unset.settings.subtitles.on, true);
  await h.connect();
  h.at(`${MONDAY} 08:59`);
  assert.equal((await h.next()).state, 'waiting');
  h.at(`${MONDAY} 12:00`);
  assert.equal((await h.next()).state, 'waiting');
  assert.deepEqual(h.hub.asked, []);
});

test('an episode that has nothing to play is skipped without a word to the TV', async (t) => {
  const h = await home(t);
  await onAir(h);
  h.hub.episode('tt0000001:1:1', 'fails');
  h.hub.episode('tt0000001:1:2', 'empty');
  assert.equal(number(await h.play()), '1x3');
});

test('nothing outside the install link is asked or handed to the TV', async (t) => {
  const h = await home(t);
  await onAir(h);
  h.hub.episode('tt0000001:1:1', 'elsewhere');
  assert.equal(number(await h.play()), '1x2');
});

test('a hunt that comes to no end is a Fail after its limit', async (t) => {
  const h = await home(t, { huntMs: 200 });
  await onAir(h);
  h.hub.episode('tt0000001:1:1', 'endless');
  assert.equal(number(await h.play()), '1x2');
});

test('after 3 Fails in a row a show rests, and then goes on', async (t) => {
  const h = await home(t);
  await onAir(h);
  for (const episode of ['1:1', '1:2', '1:3']) h.hub.episode(`tt0000001:${episode}`, 'fails');
  assert.equal((await h.settled()).state, 'waiting');
  assert.equal((await h.next()).state, 'waiting');
  assert.equal(h.hub.asked.length, 3);
  h.later(11);
  assert.equal(number(await h.play()), '2x1');
});

test('an episode the TV could not play counts once, and the next one follows', async (t) => {
  const h = await home(t);
  await onAir(h);
  const first = await h.play();
  await h.event(first.playId, 'failed', { reason: 'It did not begin.' });
  await h.event(first.playId, 'failed', { reason: 'It did not begin.' });
  const second = await h.play(first.playId);
  assert.equal(number(second), '1x2');
  await h.event(second.playId, 'started');
  await h.event(second.playId, 'failed', { reason: 'It stood still.' });
  await h.event(second.playId, 'started');
  await h.event(second.playId, 'ended');
  // Those were 2 Fails, so the show does not rest yet.
  const third = await h.play(second.playId);
  assert.equal(number(third), '1x3');
  await h.event(third.playId, 'failed');
  assert.equal((await h.settled(third.playId)).state, 'waiting');
});

test('the Hub being away is no Fail: the same episode plays once it is back', async (t) => {
  const h = await home(t);
  await onAir(h);
  await h.hub.stop();
  for (let count = 0; count < 5; count++) assert.equal((await h.settled()).state, 'waiting');
  h.hub.manifest = 'away';
  await h.hub.start();
  for (let count = 0; count < 5; count++) assert.equal((await h.settled()).state, 'waiting');
  h.hub.manifest = 'refused';
  await until(async () => (await h.next()) && (await h.get('/api/settings')).body.hub.problem === 'refused');
  assert.equal((await h.next()).state, 'waiting');
  h.hub.manifest = 'kaiju';
  assert.equal(number(await h.play()), '1x1');
});

test('an episode that was ready but never started is prepared anew for the next evening', async (t) => {
  const h = await home(t);
  await onAir(h);
  await h.block(FERRY, '2026-03-03', '09:00-10:00');
  await h.block(LAMPS, '2026-03-04', '09:00-10:00');
  const left = await h.play();
  h.at('2026-03-03 09:00');
  assert.equal((await h.play(null, true)).show, 'Ferry Lane');
  h.at('2026-03-04 09:00');
  const again = await h.play(null, true);
  assert.equal(number(again), '1x1');
  assert.notEqual(again.playId, left.playId);
});

test('a new install link takes the place of what was prepared with the old one', async (t) => {
  const h = await home(t);
  await onAir(h);
  const old = await h.play();
  await h.connect();
  const play = await h.play();
  assert.notEqual(play.playId, old.playId);
  assert.equal(number(play), '1x1');
});

test('the TV goes first: a check makes way, waits until the episode plays, and is asked again', async (t) => {
  const h = await home(t);
  await onAir(h);
  const check = (episode: number) => h.post('/api/check', { showId: FERRY.id, season: 1, episode });
  const open = h.hub.hold('tt0000002:1:1');
  const first = check(1);
  await until(() => h.hub.surveyed.length === 1);
  const second = check(2);

  const play = await h.play();
  assert.deepEqual([h.hub.surveyed, h.hub.asked], [['tt0000002:1:1'], ['tt0000001:1:1']]);
  assert.equal((await check(3)).body.state, 'busy');

  open();
  await h.event(play.playId, 'started');
  assert.equal((await first).body.state, 'available');
  assert.equal((await second).body.state, 'available');
  assert.deepEqual(h.hub.surveyed.slice(1), ['tt0000002:1:1', 'tt0000002:1:2']);
});

test('the end of one episode does not let a check in while the next one is prepared', async (t) => {
  const h = await home(t);
  await onAir(h);
  const first = await h.play();
  await h.event(first.playId, 'started');
  const second = await h.play(first.playId);
  await h.event(first.playId, 'ended');
  const check = () => h.post('/api/check', { showId: FERRY.id, season: 1, episode: 1 });
  assert.equal((await check()).body.state, 'busy');
  await h.event(second.playId, 'started');
  assert.equal((await check()).body.state, 'available');
});

test('a TV that was switched off before its episode began does not keep checks waiting for ever', async (t) => {
  const h = await home(t, { unstartedMs: 100 });
  await onAir(h);
  await h.play();
  const state = async () => (await h.post('/api/check', { showId: FERRY.id, season: 1, episode: 1 })).body.state;
  assert.equal(await until(async () => (await state()) !== 'busy' && 'free'), 'free');
});

test('the night the clocks go forward, no time is lost or shown twice', async (t) => {
  const h = await home(t);
  await h.connect();
  await h.block(LAMPS, '2026-03-08', '01:00-02:30');
  await h.block(FERRY, '2026-03-08', '02:30-04:00');
  h.at('2026-03-08 01:59');
  const lamps = await h.watch();
  assert.equal(lamps.show, 'The Lamp Makers');
  h.later(1); // 3:00
  const ferry = await h.watch(lamps.playId);
  assert.equal(ferry.show, 'Ferry Lane');
  h.later(60); // 4:00
  assert.equal((await h.settled(ferry.playId)).state, 'waiting');
});

test('the night the clocks go back, a block lasts through the hour that comes twice', async (t) => {
  const h = await home(t);
  await h.connect();
  await h.block(LAMPS, '2026-11-01', '00:30-02:00');
  await h.block(FERRY, '2026-11-01', '02:00-03:00');
  h.at('2026-11-01 01:30');
  const first = await h.watch();
  h.later(60); // 1:30 again
  const second = await h.watch(first.playId);
  assert.equal(second.show, 'The Lamp Makers');
  h.later(30); // 2:00
  assert.equal((await h.watch(second.playId)).show, 'Ferry Lane');
});

test('the TV plays on while the site with the shows is away, and a week-old list is made new', async (t) => {
  const h = await home(t);
  await onAir(h);
  await h.block(LAMPS, '2026-03-10', '09:00-23:00');
  h.titles.away = true;
  const asked = h.titles.asked.length;
  let play = await h.watch();
  assert.equal(h.titles.asked.length, asked);

  h.at('2026-03-10 09:00');
  play = await h.watch(play.playId);
  assert.equal(number(play), '1x2');
  await until(() => h.titles.asked.length > asked);

  h.titles.away = false;
  h.titles.show({ ...LAMPS, seasons: [4, 2] });
  h.later(120);
  play = await h.watch(play.playId);
  assert.equal(number(play), '1x3');
  await until(async () => (await h.get('/api/show?id=tt0000001')).body.episodes.length === 6);
  assert.equal(number(await h.watch(play.playId)), '1x4');
});

test('a disk that takes nothing more does not stop the TV, but the page hears of it', { skip: process.getuid?.() === 0 }, async (t) => {
  const h = await home(t);
  await onAir(h);
  t.mock.method(console, 'error', () => {});
  chmodSync(h.folder, 0o500);
  try {
    const first = await h.watch();
    assert.equal(number(await h.watch(first.playId)), '1x2');
    const block = { showId: FERRY.id, date: '2026-03-03', start: '09:00', end: '10:00' };
    assert.equal((await h.post('/api/blocks', block)).status, 500);
  } finally {
    chmodSync(h.folder, 0o700);
  }
  assert.deepEqual((await h.get('/api/blocks?from=2026-03-03')).body.blocks, []);
});

test('what makes no sense from the TV is refused, and an unknown Play counts for nothing', async (t) => {
  const h = await home(t);
  await onAir(h);
  assert.equal((await h.post('/api/tv/next', { after: 7 })).status, 400);
  assert.equal((await h.post('/api/tv/event', { playId: 'x', event: 'exploded' })).status, 400);
  assert.equal((await h.post('/api/tv/event', { event: 'started' })).status, 400);
  await h.event('no-such-play', 'started');
  assert.equal(number(await h.play('no-such-play')), '1x1');
});

test('an episode that was being prepared when the server went off is forgotten when it is back much later', async (t) => {
  const h = await home(t);
  await onAir(h);
  await h.block(FERRY, '2026-03-03', '09:00-10:00');
  h.hub.hold('tt0000001:1:1');
  await h.next();
  await until(() => h.hub.asked.length === 1);
  await h.stopServer();
  h.at('2026-03-03 09:00');
  await h.startServer();
  assert.equal((await h.play()).show, 'Ferry Lane');
});

test('an error nobody thought of costs an episode and never the server, and the page hears of it', async (t) => {
  const h = await home(t, { huntMs: -1 });
  await onAir(h);
  const said = t.mock.method(console, 'error', () => {});
  assert.equal((await h.settled()).state, 'waiting');
  const { problems } = (await h.get('/api/now')).body;
  assert.equal(problems.at(-1).what, 'GramTV stumbled over it. Its log says more.');
  assert.match(String(said.mock.calls[0]!.arguments[0]), /RangeError/);
  assert.deepEqual(h.hub.asked, []);
});
