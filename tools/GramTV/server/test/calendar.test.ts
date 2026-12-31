import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FERRY, home, LAMPS, until } from './harness/index.ts';

test('a show is found by its name, with the year beside it', async (t) => {
  const h = await home(t);
  h.titles.show({ id: 'tt0000003', name: 'Ferry Lane', year: '2011', seasons: [1] });
  const found = await h.get('/api/shows?search=ferry%20lane');
  assert.deepEqual(found.body.shows, [
    { id: 'tt0000002', name: 'Ferry Lane', year: '1988' },
    { id: 'tt0000003', name: 'Ferry Lane', year: '2011' },
  ]);
  assert.deepEqual((await h.get('/api/shows?search=no%2F..%2Fsuch')).body.shows, []);
  assert.equal((await h.get('/api/shows?search=%20')).status, 400);
});

test('a show comes with its episodes in order, without specials and without those that were not shown yet', async (t) => {
  const h = await home(t);
  h.titles.show({
    id: 'tt0000004',
    name: 'The Long Pier',
    year: '1970–',
    runtime: '1h 5min',
    seasons: [1, 1],
    more: [
      { season: 1, episode: 2, name: 'No date', released: null },
      { season: 2, episode: 2, name: 'Next week', released: '2026-03-09T00:00:00.000Z' },
      { season: 2, episode: 'x' },
    ],
  });
  const show = (await h.get('/api/show?id=tt0000004')).body;
  assert.equal(show.minutes, 65);
  assert.deepEqual(show.next, { season: 1, episode: 1 });
  assert.deepEqual(show.episodes, [
    { season: 1, episode: 1, title: 'The Long Pier 1x1' },
    { season: 1, episode: 2, title: 'No date' },
    { season: 2, episode: 1, title: 'The Long Pier 2x1' },
  ]);
  assert.equal((await h.get('/api/show?id=tt0000099')).status, 404);
  assert.equal((await h.get('/api/show?id=..%2Fsecret')).status, 400);
});

test('while the site with the shows is away, the page says so', async (t) => {
  const h = await home(t);
  h.titles.away = true;
  const found = await h.get('/api/shows?search=ferry');
  assert.equal(found.status, 502);
  assert.match(found.body.error, /did not answer/);
  const block = { showId: FERRY.id, date: '2026-03-02', start: '09:00', end: '10:00' };
  assert.equal((await h.post('/api/blocks', block)).status, 502);
});

test('a block stands on the schedule, also after a restart', async (t) => {
  const h = await home(t);
  const evening = await h.block(LAMPS, '2026-03-03', '19:00-21:00');
  const morning = await h.block(FERRY, '2026-03-03', '09:00-10:30', { mustSee: true });
  await h.restartServer();
  const { today, blocks } = (await h.get('/api/blocks')).body;
  assert.equal(today, '2026-03-02');
  assert.deepEqual(blocks, [morning, evening]);
  assert.deepEqual(morning, {
    id: morning.id,
    showId: FERRY.id,
    show: 'Ferry Lane',
    year: '1988',
    date: '2026-03-03',
    start: '09:00',
    end: '10:30',
    mustSee: true,
    over: false,
    lock: 'open',
    looksAgain: null,
    episodes: [1, 2, 3, 4].map((episode) => ({
      season: 1,
      episode,
      title: `Ferry Lane 1x${episode}`,
      checked: false,
      used: false,
    })),
  });
  assert.equal(evening.mustSee, false);
});

test('the page gets the blocks of the dates it asks for, with one that began the evening before', async (t) => {
  const h = await home(t);
  await h.block(LAMPS, '2026-03-03', '22:00-01:00');
  await h.block(FERRY, '2026-03-03', '20:00-22:00');
  await h.block(FERRY, '2026-03-04', '09:00-10:00');
  await h.block(FERRY, '2026-03-05', '09:00-10:00');
  const { blocks } = (await h.get('/api/blocks?from=2026-03-04&to=2026-03-04')).body;
  assert.deepEqual(
    blocks.map((block: { date: string; start: string }) => `${block.date} ${block.start}`),
    ['2026-03-03 22:00', '2026-03-04 09:00'],
  );
  assert.equal((await h.get('/api/blocks?from=tomorrow')).status, 400);
});

test('blocks may touch but not overlap, also over midnight', async (t) => {
  const h = await home(t);
  await h.block(LAMPS, '2026-03-03', '22:00-01:00');
  await h.block(FERRY, '2026-03-04', '01:00-02:00');
  await h.block(FERRY, '2026-03-03', '21:00-22:00');
  const add = (date: string, start: string, end: string) => h.post('/api/blocks', { showId: FERRY.id, date, start, end });
  for (const [date, start, end] of [
    ['2026-03-04', '00:30', '01:00'],
    ['2026-03-03', '21:30', '22:30'],
    ['2026-03-03', '12:00', '12:00'],
    ['2026-03-04', '01:59', '03:00'],
  ] as const) {
    const answer = await add(date, start, end);
    assert.equal(answer.status, 409, `${date} ${start}`);
    assert.match(answer.body.error, /The Lamp Makers|Ferry Lane/);
  }
});

test('a block that makes no sense is refused', async (t) => {
  const h = await home(t);
  const good = { showId: FERRY.id, date: '2026-03-03', start: '09:00', end: '10:00' };
  for (const bad of [
    { date: '2026-02-30' },
    { date: '../../etc' },
    { date: null },
    { start: '24:00' },
    { end: '9:00' },
    { showId: 'constructor' },
    { showId: 7 },
    { mustSee: 'yes' },
    { date: '2026-03-01' },
  ]) {
    assert.equal((await h.post('/api/blocks', { ...good, ...bad })).status, 400, JSON.stringify(bad));
  }
  assert.equal((await h.post('/api/blocks', { ...good, showId: 'tt0000099' })).status, 404);
  assert.deepEqual((await h.get('/api/blocks')).body.blocks, []);
});

test('a check says whether Codename: Kaiju has anything to play for an episode', async (t) => {
  const h = await home(t);
  const check = async (episode: number) =>
    (await h.post('/api/check', { showId: LAMPS.id, season: 1, episode })).body.state;
  assert.equal(await check(1), 'no-link');
  await h.connect();
  h.hub.episode('tt0000001:1:2', 'empty');
  h.hub.episode('tt0000001:1:3', 'never-plays');
  assert.equal(await check(1), 'available');
  assert.equal(await check(2), 'nothing');
  assert.equal(await check(3), 'nothing');
  assert.deepEqual([h.hub.surveyed.length, h.hub.asked, h.hub.opened], [3, [], []]);
  h.hub.survey = 'off';
  h.hub.episode('tt0000001:1:4', 'fails');
  assert.equal(await check(4), 'nothing');
  assert.equal(await check(3), 'nothing');
  assert.equal(await check(1), 'available');
  assert.deepEqual([h.hub.surveyed.length, h.hub.asked.length, h.hub.opened], [3, 3, []]);
  h.hub.survey = 'on';
  h.hub.episode('tt0000001:1:1', 'away');
  assert.equal(await check(1), 'away');
  assert.equal((await h.get('/api/settings')).body.hub.problem, 'away');
  h.hub.manifest = 'refused';
  h.hub.episode('tt0000001:1:1', 'refused');
  assert.equal(await check(1), 'refused');
  assert.equal((await h.get('/api/settings')).body.hub.problem, 'refused');
  h.hub.episode('tt0000001:1:1', 'plays');
  assert.equal(await check(1), 'available');
  assert.equal((await h.get('/api/settings')).body.hub.problem, null);
  assert.equal((await h.post('/api/check', { showId: '../x', season: 1, episode: 1 })).status, 400);
  assert.equal((await h.post('/api/check', { showId: LAMPS.id, season: 0, episode: 1 })).status, 400);
});

test('a check that takes too long cannot tell', async (t) => {
  const h = await home(t, { checkHuntMs: 200 });
  await h.connect();
  h.hub.episode('tt0000001:1:1', 'endless');
  const check = async () => (await h.post('/api/check', { showId: LAMPS.id, season: 1, episode: 1 })).body.state;
  h.hub.survey = 'off';
  assert.equal(await check(), 'unknown');
  h.hub.survey = 'on';
  t.after(h.hub.hold('tt0000001:1:1'));
  assert.equal(await check(), 'unknown');
  assert.equal((await h.get('/api/settings')).body.hub.problem, null);
});

test('the Hub is asked about one episode at a time', async (t) => {
  const h = await home(t);
  await h.connect();
  h.hub.mostAtOnce = 0;
  const open = h.hub.hold('tt0000001:1:1');
  const checks = [1, 2, 3].map((episode) => h.post('/api/check', { showId: LAMPS.id, season: 1, episode }));
  await until(() => h.hub.surveyed.length === 1);
  open();
  await Promise.all(checks);
  assert.deepEqual(h.hub.surveyed, ['tt0000001:1:1', 'tt0000001:1:2', 'tt0000001:1:3']);
  assert.equal(h.hub.mostAtOnce, 1);
});

test('the page gets the shows of this home, the one that was last used first', async (t) => {
  const h = await home(t);
  const shows = async () => (await h.get('/api/blocks')).body.shows.map((show: { name: string }) => show.name);
  assert.deepEqual(await shows(), []);
  await h.block(FERRY, '2026-03-03', '09:00-10:00');
  await h.block(LAMPS, '2026-03-03', '10:00-11:00');
  assert.deepEqual(await shows(), ['The Lamp Makers', 'Ferry Lane']);
  await h.block(FERRY, '2026-03-04', '09:00-10:00');
  await h.restartServer();
  assert.deepEqual((await h.get('/api/blocks')).body.shows, [
    { id: FERRY.id, name: 'Ferry Lane', year: '1988' },
    { id: LAMPS.id, name: 'The Lamp Makers', year: '1974' },
  ]);
});

test('the site with the shows is asked once for the same words, and once for a show that is then put on', async (t) => {
  const h = await home(t);
  const search = async (words: string) => (await h.get(`/api/shows?search=${encodeURIComponent(words)}`)).body.shows;
  h.titles.away = true;
  assert.equal(await search('ferry'), undefined);
  h.titles.away = false;
  const first = await search('ferry');
  assert.equal(first.length, 1);
  h.titles.asked.length = 0;
  assert.deepEqual(await search(' Ferry '), first);
  assert.deepEqual(h.titles.asked, []);
  h.later(61);
  await search('ferry');
  assert.equal(h.titles.asked.length, 1);

  h.titles.asked.length = 0;
  const show = (await h.get(`/api/show?id=${FERRY.id}`)).body;
  assert.equal(show.minutes, 22);
  assert.equal(show.breakMinutes, 3);
  await h.block(FERRY, '2026-03-03', '09:00-10:00');
  assert.deepEqual(h.titles.asked, [`/meta/series/${FERRY.id}.json`]);
});
