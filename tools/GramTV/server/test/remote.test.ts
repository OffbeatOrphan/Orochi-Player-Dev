// The TV as the Now Playing bar sees it, and the buttons of the bar.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FERRY, GARDEN, HARBOR, home, LAMPS, number, until } from './harness/index.ts';
import type { Home, Json } from './harness/index.ts';

const MONDAY = '2026-03-02';
const MINUTE = 60_000;
const HALF_HOUR = 30 * MINUTE;

const named = (play: Json) => `${play.show} ${number(play)}`;
const at = (time: string, date = MONDAY) => ({ date, time });

/** It is Monday 9:10, The Lamp Makers are on until 12:00, and the TV plays their first episode since 9:10. */
async function playing(t: Parameters<typeof home>[0]): Promise<{ h: Home; play: Json }> {
  const h = await home(t);
  await h.connect();
  await h.safetyNet(HARBOR, GARDEN);
  await h.block(LAMPS, MONDAY, '09:00-12:00');
  h.at(`${MONDAY} 09:10`);
  const play = await h.play(null, true);
  await h.event(play.playId, 'started');
  await h.beat(play.playId, { positionMs: 0, durationMs: HALF_HOUR });
  return { h, play };
}

/** Lets time pass while the TV sends its heartbeats. */
async function goesOn(h: Home, minutes: number, playId: string | null): Promise<void> {
  for (let count = 0; count < minutes * 5; count++) {
    h.later(1 / 5);
    await h.beat(playId, { positionMs: 0, durationMs: HALF_HOUR });
  }
}

test('the bar knows what plays, how far it is and why, and what comes next', async (t) => {
  const { h, play } = await playing(t);
  assert.deepEqual(await h.beat(play.playId, { positionMs: 4 * MINUTE, durationMs: HALF_HOUR }), []);
  let now = await h.now();
  assert.deepEqual(now.tv, { state: 'on', since: at('09:10'), doing: 'playing' });
  assert.deepEqual(now.play, {
    playId: play.playId,
    showId: LAMPS.id,
    show: 'The Lamp Makers',
    season: 1,
    episode: 1,
    title: 'The Lamp Makers 1x1',
    why: 'block',
    startsAt: null,
    positionMs: 4 * MINUTE,
    durationMs: HALF_HOUR,
  });
  assert.equal(now.next, null);
  assert.equal(now.waitsFor, null);
  assert.deepEqual(now.problems, []);

  await goesOn(h, 26, play.playId);
  const second = await h.play(play.playId, false, 7 * MINUTE);
  now = await h.now();
  assert.equal(now.play.playId, play.playId);
  assert.equal(named(now.next), 'The Lamp Makers 1x2');
  assert.deepEqual(now.next.startsAt, at('09:43'));

  await goesOn(h, 4, play.playId);
  await h.event(play.playId, 'ended');
  await h.beat(null, { state: 'upNext' });
  now = await h.now();
  assert.equal(now.tv.doing, 'upNext');
  assert.equal(now.play.playId, second.playId);
  assert.deepEqual(now.play.startsAt, at('09:43'));
  assert.equal(now.next, null);
});

test('the TV is asleep after 3 missed heartbeats, since the last one, also after a restart', async (t) => {
  const { h, play } = await playing(t);
  await goesOn(h, 10, play.playId);
  h.later(14 / 60);
  assert.equal((await h.now()).tv.state, 'on');
  h.later(2 / 60);
  let now = await h.now();
  assert.deepEqual(now.tv, { state: 'asleep', since: at('09:20'), doing: null });
  assert.equal(now.play, null);
  await h.restartServer();
  h.at('2026-03-04 07:00');
  assert.deepEqual((await h.now()).tv, { state: 'asleep', since: at('09:20'), doing: null });
  await h.beat(null);
  assert.deepEqual((await h.now()).tv, { state: 'on', since: at('07:00', '2026-03-04'), doing: 'waiting' });
});

test('a TV that never said anything is not asleep but unknown', async (t) => {
  const h = await home(t);
  assert.deepEqual((await h.now()).tv, { state: 'never', since: null, doing: null });
});

test('a restart of the server does not make the TV look as if it had been off', async (t) => {
  const { h, play } = await playing(t);
  await goesOn(h, 5, play.playId);
  await h.restartServer();
  assert.equal((await h.now()).tv.state, 'on');
  await h.beat(play.playId, { positionMs: 5 * MINUTE, durationMs: HALF_HOUR });
  const now = await h.now();
  assert.deepEqual(now.tv.since, at('09:10'));
  assert.equal(now.play.playId, play.playId);
});

test('Skip Episode: the TV hears it with its next heartbeat until it says it did it, and gets the next episode', async (t) => {
  const { h, play } = await playing(t);
  h.later(1 / 20);
  assert.equal((await h.post('/api/skip', { playId: play.playId })).status, 200);
  let press = (await h.now()).presses.skip;
  assert.deepEqual(press, { at: at('09:10'), doneAt: null, missed: false });

  const commands = await h.beat(play.playId);
  assert.deepEqual(commands.map((command: Json) => command.do), ['skip']);
  assert.deepEqual(await h.beat(play.playId), commands);
  h.later(1);
  assert.deepEqual(await h.beat(null, { state: 'loading', done: [commands[0].id] }), []);
  press = (await h.now()).presses.skip;
  assert.deepEqual(press.doneAt, at('09:11'));
  assert.equal(named(await h.play(play.playId)), 'The Lamp Makers 1x2');
  // It was no Fail.
  assert.deepEqual((await h.now()).problems, []);
});

test('Skip Episode with Up Next break sends skip-break and schedules next episode after upNextMs', async (t) => {
  const { h, play } = await playing(t);
  assert.equal((await h.post('/api/skip', { playId: play.playId, withBreak: true })).status, 200);
  const commands = await h.beat(play.playId);
  assert.deepEqual(commands.map((command: Json) => command.do), ['skip-break']);
  assert.equal((await h.now()).play?.startsAt?.time, '09:13');
  assert.equal((await h.post('/api/skip', { playId: play.playId, withBreak: 'yes' })).status, 400);
});

test('Skip Episode clicked twice skips one episode, and the next one is prepared at once', async (t) => {
  const { h, play } = await playing(t);
  await h.post('/api/skip', { playId: play.playId });
  await until(() => h.hub.asked.length === 2);
  assert.equal((await h.post('/api/skip', { playId: play.playId })).status, 409);
  assert.equal(named(await h.play(play.playId)), 'The Lamp Makers 1x2');
});

test('Skip Episode while the next one is being prepared or shown as Up Next passes that one over', async (t) => {
  const { h, play } = await playing(t);
  await h.event(play.playId, 'ended');
  const open = h.hub.hold(`${LAMPS.id}:1:2`);
  await h.next(play.playId, false, 3 * MINUTE);
  await h.beat(null, { state: 'upNext' });
  const shown = (await h.now()).play;
  assert.equal(named(shown), 'The Lamp Makers 1x2');
  assert.equal((await h.post('/api/skip', { playId: shown.playId })).status, 200);
  open();
  const third = await h.play(play.playId);
  assert.equal(named(third), 'The Lamp Makers 1x3');
  // One the TV has already, but did not start.
  await h.beat(third.playId, { state: 'loading' });
  await h.post('/api/skip', { playId: third.playId });
  assert.equal(named(await h.play(third.playId)), 'The Lamp Makers 2x1');
});

test('Skip Episode chooses by the clock of now, not of the end of what is skipped', async (t) => {
  const { h, play } = await playing(t);
  await h.block(FERRY, MONDAY, '12:00-13:00');
  h.at(`${MONDAY} 11:44`);
  await h.beat(play.playId);
  // In 7 minutes hardly any of another episode would fit in the block.
  assert.equal((await h.play(play.playId, false, 7 * MINUTE)).show, 'Ferry Lane');
  await h.post('/api/skip', { playId: play.playId });
  assert.equal(named(await h.play(play.playId)), 'The Lamp Makers 1x2');
});

test('an episode that ends by itself just after the click does not cost the next one', async (t) => {
  const { h, play } = await playing(t);
  const second = await h.play(play.playId, false, MINUTE);
  await h.post('/api/skip', { playId: play.playId });
  await h.event(play.playId, 'ended');
  await h.event(second.playId, 'started');
  assert.deepEqual(await h.beat(second.playId), []);
  assert.notEqual((await h.now()).presses.skip.doneAt, null);
  assert.equal((await h.now()).play.playId, second.playId);
});

test('Switch Now leaves what plays for the block that is on by now', async (t) => {
  const { h, play } = await playing(t);
  await h.block(FERRY, MONDAY, '12:00-13:00');
  h.at(`${MONDAY} 11:45`);
  await h.beat(play.playId);
  assert.equal((await h.post('/api/switch', {})).status, 409);
  h.at(`${MONDAY} 12:01`);
  await h.beat(play.playId);
  assert.equal((await h.post('/api/switch', {})).status, 200);
  const [command] = await h.beat(play.playId);
  assert.equal(command.do, 'switch');
  const ferry = await h.play(play.playId);
  assert.equal(named(ferry), 'Ferry Lane 1x1');
  await h.beat(ferry.playId, { state: 'loading', done: [command.id] });
  assert.equal((await h.post('/api/switch', {})).status, 409);
});

test('Switch Now during the hunt for the next episode goes to the edited block, and nothing old comes back', async (t) => {
  const { h, play } = await playing(t);
  const open = h.hub.hold(`${LAMPS.id}:1:2`);
  await h.next(play.playId, false, 7 * MINUTE);
  await until(() => h.hub.asked.includes(`${LAMPS.id}:1:2`));
  // Another show has the block now, as an edit on the page does it.
  await h.stopServer();
  h.edit((state) => {
    state.blocks[0]!.showId = FERRY.id;
    state.shows[FERRY.id] = { ...state.shows[LAMPS.id]!, name: 'Ferry Lane' };
  });
  await h.startServer();
  await h.next(play.playId, false, 7 * MINUTE);
  await h.beat(play.playId);
  assert.equal((await h.post('/api/switch', {})).status, 200);
  open();
  const ferry = await h.play(play.playId);
  assert.equal(named(ferry), 'Ferry Lane 1x1');
  await h.beat(null, { state: 'loading' });
  await h.event(ferry.playId, 'started');
  assert.equal(named(await h.play(ferry.playId)), 'Ferry Lane 1x2');
});

test('Switch Now right after an episode began leaves it, though no heartbeat told of it yet', async (t) => {
  const { h, play } = await playing(t);
  await h.block(FERRY, MONDAY, '12:00-13:00');
  h.at(`${MONDAY} 11:47`);
  await h.event(play.playId, 'ended');
  const second = await h.play(play.playId);
  h.at(`${MONDAY} 11:59`);
  h.later(50 / 60);
  await h.beat(null, { state: 'loading' });
  h.later(2 / 60);
  await h.event(second.playId, 'started');
  h.later(9 / 60); // 12:00:01
  assert.equal((await h.post('/api/switch', {})).status, 200);
  const commands = await h.beat(second.playId);
  assert.deepEqual(commands.map((command: Json) => command.do), ['switch']);
  assert.equal((await h.now()).presses.switch.doneAt, null);
  assert.equal(named(await h.play(second.playId)), 'Ferry Lane 1x1');
});

test('Switch Now after an edit ends the countdown to the old show, also when the TV has that one loaded', async (t) => {
  for (const isLoaded of [false, true]) {
    const { h, play } = await playing(t);
    const { id } = (await h.get('/api/blocks')).body.blocks[0];
    const old = await h.play(play.playId, false, 3 * MINUTE);
    await h.event(play.playId, 'ended');
    const upNext = () => h.beat(isLoaded ? old.playId : null, { state: 'upNext' });
    await upNext();
    await h.post('/api/blocks', { id, showId: FERRY.id, date: MONDAY, start: '09:00', end: '12:00' });
    await upNext();
    // That is still what the card says.
    let now = await h.now();
    assert.equal(named(now.play), 'The Lamp Makers 1x2');
    assert.equal(now.next.show, 'Ferry Lane');
    assert.equal((await h.post('/api/switch', {})).status, 200);
    const [command] = await upNext();
    assert.equal(command.do, 'switch');
    await h.beat(null, { state: 'loading', done: [command.id] });
    assert.equal(named(await h.play(play.playId)), 'Ferry Lane 1x1');
    now = await h.now();
    assert.equal(named(now.play), 'Ferry Lane 1x1');
    assert.equal((await h.post('/api/switch', {})).status, 409);
  }
});

test('after a restart the bar and Skip Episode still mean the episode that plays, not the one prepared after it', async (t) => {
  const { h, play } = await playing(t);
  const second = await h.play(play.playId, false, 7 * MINUTE);
  // It broke off, so the last heartbeat it wrote down is an old one.
  await h.stopServer();
  h.later(50 / 60);
  await h.startServer();
  const now = await h.now();
  assert.equal(now.tv.state, 'on');
  assert.equal(now.play.playId, play.playId);
  assert.equal(now.next.playId, second.playId);
  assert.equal((await h.post('/api/skip', { playId: now.play.playId })).status, 200);
  assert.equal((await h.beat(play.playId))[0].do, 'skip');
  assert.equal((await h.now()).presses.skip.missed, false);
  assert.equal((await h.play(play.playId)).playId, second.playId);
});

test('Switch Now ends a catch-up for the day', async (t) => {
  const h = await home(t);
  h.at(`${MONDAY} 06:00`);
  await h.connect();
  await h.block(FERRY, MONDAY, '07:00-08:00', { mustSee: true });
  await h.block(LAMPS, MONDAY, '08:00-12:00');
  h.at(`${MONDAY} 09:00`);
  const ferry = await h.play(null, true);
  assert.equal(ferry.show, 'Ferry Lane');
  await h.beat(ferry.playId, { state: 'loading' });
  assert.equal((await h.now()).play.why, 'catch-up');
  assert.equal((await h.post('/api/switch', {})).status, 200);
  assert.equal((await h.play(ferry.playId)).show, 'The Lamp Makers');
});

test('a button never leaves her with a dark screen: without anything to go on with, it is refused', async (t) => {
  const { h, play } = await playing(t);
  for (const { id } of [HARBOR, GARDEN]) await h.post('/api/safety-net', { showId: id, on: false });
  h.at(`${MONDAY} 12:05`);
  await h.beat(play.playId);
  for (const answer of [await h.post('/api/skip', { playId: play.playId }), await h.post('/api/switch', {})]) {
    assert.equal(answer.status, 409);
    assert.match(answer.body.error, /nothing/i);
  }
  assert.deepEqual(await h.beat(play.playId), []);
});

test('while the Hub is away no button takes the episode off the screen, as nothing could follow it', async (t) => {
  const { h, play } = await playing(t);
  await h.block(FERRY, MONDAY, '12:00-13:00');
  h.at(`${MONDAY} 12:01`);
  await h.beat(play.playId);
  await h.hub.stop();
  for (const answer of [await h.post('/api/skip', { playId: play.playId }), await h.post('/api/switch', {})]) {
    assert.equal(answer.status, 409);
    assert.match(answer.body.error, /Kaiju/);
  }
  assert.deepEqual(await h.beat(play.playId), []);
  await h.hub.start();
  assert.equal((await h.post('/api/switch', {})).status, 200);
});

test('a TV that is asleep takes no button, and one it slept through is not done days later', async (t) => {
  const { h, play } = await playing(t);
  await h.post('/api/skip', { playId: play.playId });
  h.at('2026-03-05 09:00');
  assert.equal((await h.post('/api/skip', { playId: play.playId })).status, 409);
  assert.equal((await h.post('/api/switch', {})).status, 409);
  assert.equal((await h.now()).presses.skip.missed, true);
  assert.deepEqual(await h.beat(null), []);
  assert.equal((await h.now()).presses.skip.missed, true);
});

test('Subtitles go off and on with the next heartbeat, and stay so', async (t) => {
  const { h, play } = await playing(t);
  assert.equal((await h.now()).subtitlesOn, true);
  assert.equal((await h.post('/api/subtitles', { on: 'no' })).status, 400);
  assert.equal((await h.post('/api/subtitles', { on: false })).status, 200);
  let now = await h.now();
  assert.equal(now.subtitlesOn, false);
  assert.equal(now.presses.subtitles.doneAt, null);
  h.later(1 / 12);
  const beat = { playId: play.playId, state: 'playing', positionMs: 0, durationMs: 0, error: null, version: '1' };
  assert.equal((await h.post('/api/tv/heartbeat', beat)).body.settings.subtitles.on, false);
  now = await h.now();
  assert.deepEqual(now.presses.subtitles.doneAt, at('09:10'));
  await h.restartServer();
  assert.equal((await h.next()).settings.subtitles.on, false);
});

test('a click is not lost when the server restarts before the TV heard it', async (t) => {
  const { h, play } = await playing(t);
  await h.post('/api/skip', { playId: play.playId });
  await h.restartServer();
  assert.equal((await h.beat(play.playId))[0].do, 'skip');
});

test('an edited block brings the right episode while the old one still plays, without a question of the TV', async (t) => {
  const { h, play } = await playing(t);
  await h.play(play.playId, false, 9 * MINUTE);
  await h.post('/api/safety-net', { showId: HARBOR.id, on: false });
  await h.stopServer();
  h.edit((state) => (state.blocks[0]!.end = '09:15'));
  await h.startServer();
  await h.beat(play.playId);
  await until(async () => (await h.now()).next?.show === 'Garden Hour');
  assert.equal(named(await h.play(play.playId)), 'Garden Hour 1x1');
});

test('within the safety net Skip Episode gives the next show its turn, and Switch Now has nothing to change', async (t) => {
  const h = await home(t);
  await h.connect();
  await h.safetyNet(HARBOR, GARDEN);
  const harbor = await h.play(null, true);
  await h.beat(harbor.playId, { state: 'loading' });
  assert.equal((await h.now()).play.why, 'safety-net');
  // One that did not start had its turn too when it is skipped.
  await h.post('/api/skip', { playId: harbor.playId });
  const garden = await h.play(harbor.playId);
  assert.equal(named(garden), 'Garden Hour 1x1');
  await h.event(garden.playId, 'started');
  await h.beat(garden.playId);
  assert.equal((await h.post('/api/switch', {})).status, 409);
  await h.post('/api/skip', { playId: garden.playId });
  assert.equal(named(await h.play(garden.playId)), 'Harbor Nights 1x2');
});

// Problems

test('the bar lists the last 20 problems, the newest first, with their time and episode', async (t) => {
  const { h, play } = await playing(t);
  h.later(3);
  await h.event(play.playId, 'failed', { reason: 'the picture stood still' });
  await h.beat(null, { error: 'the picture stood still' });
  await h.beat(null, { error: 'the picture stood still' });
  assert.deepEqual((await h.now()).problems, [
    { at: at('09:13'), what: 'The picture stood still.', episode: { show: 'The Lamp Makers', season: 1, episode: 1 } },
  ]);
  let after = play.playId;
  for (let count = 0; count < 25; count++) {
    h.later(15);
    const next = await h.play(after);
    await h.event(next.playId, 'failed', { reason: `number ${count}` });
    after = next.playId;
  }
  const { problems } = await h.now();
  assert.equal(problems.length, 20);
  assert.equal(problems[0].what, 'Number 24.');
});

test('a show that is given up is among the problems, with what takes its place', async (t) => {
  const { h, play } = await playing(t);
  for (const episode of ['1:2', '1:3', '2:1']) h.hub.episode(`${LAMPS.id}:${episode}`, 'fails');
  const next = await h.play(play.playId, false, 7 * MINUTE);
  const now = await h.now();
  assert.equal(now.next.why, 'safety-net');
  assert.equal(now.next.playId, next.playId);
  assert.equal(now.problems[0].what, 'The Lamp Makers failed 3 times in a row. The safety net takes the rest of its block.');
  assert.equal(now.problems[1].what, 'Codename: Kaiju found no copy that plays.');
});

test('a Hub that is away is one problem, however often it is asked, and the bar says why the TV waits', async (t) => {
  const { h, play } = await playing(t);
  await h.hub.stop();
  h.later(1);
  await h.event(play.playId, 'failed', { reason: 'the picture stood still' });
  for (let count = 0; count < 5; count++) {
    await h.settled(play.playId);
    await h.beat(null, { error: 'the picture stood still' });
  }
  let now = await h.now();
  assert.equal(now.waitsFor, 'away');
  assert.deepEqual(now.problems.map((problem: Json) => problem.what), ['The picture stood still. Codename: Kaiju was away.']);
  await h.hub.start();
  const again = await h.play(play.playId);
  await h.event(again.playId, 'started');
  await h.beat(again.playId);
  assert.equal((await h.now()).waitsFor, null);
  await h.hub.stop();
  await h.settled(again.playId, false, 7 * MINUTE);
  await h.settled(again.playId, false, 7 * MINUTE);
  now = await h.now();
  assert.equal(now.problems.length, 2);
  assert.equal(now.problems[0].what, 'Codename: Kaiju did not answer.');
});

test('the bar tells a TV with nothing scheduled from one whose shows all have to rest', async (t) => {
  const h = await home(t);
  await h.connect();
  await h.next();
  await h.beat(null);
  assert.equal((await h.now()).waitsFor, 'nothing');
  await h.block(LAMPS, MONDAY, '08:00-12:00');
  for (const episode of ['1:1', '1:2', '1:3']) h.hub.episode(`${LAMPS.id}:${episode}`, 'fails');
  await h.settled();
  assert.equal((await h.now()).waitsFor, 'resting');
});

test('a heartbeat that makes no sense is refused, and one of a TV that says too little is not', async (t) => {
  const { h, play } = await playing(t);
  assert.equal((await h.post('/api/tv/heartbeat', { playId: 7, state: 'playing' })).status, 400);
  assert.equal((await h.post('/api/tv/heartbeat', { playId: play.playId, state: 'dancing' })).status, 400);
  assert.equal((await h.post('/api/tv/heartbeat', { state: 'waiting' })).status, 200);
  assert.equal((await h.post('/api/tv/heartbeat', { playId: 'x', state: 'playing', positionMs: 'far', done: 'all' })).status, 200);
  const now = await h.now();
  assert.equal(now.tv.doing, 'playing');
  assert.equal(now.play, null);
});

// The cards

test('the greeting goes by the time of day, and the cards say what was typed on the page', async (t) => {
  const h = await home(t);
  const greeting = async (time: string) => {
    h.at(`${MONDAY} ${time}`);
    return (await h.next()).settings.card.greeting;
  };
  assert.equal(await greeting('03:59'), 'Good evening!');
  assert.equal(await greeting('04:00'), 'Good morning!');
  assert.equal(await greeting('11:59'), 'Good morning!');
  assert.equal(await greeting('12:00'), 'Good afternoon!');
  assert.equal(await greeting('16:59'), 'Good afternoon!');
  assert.equal(await greeting('17:00'), 'Good evening!');

  const cards = {
    morning: 'Good morning, Wilhelmina!',
    afternoon: 'Hello <b>Wilhelmina</b>',
    evening: '',
    signature: 'Your friends at the lamp shop',
    breakMinutes: 0,
    welcomeMinutes: 2.5,
  };
  const { status, body } = await h.post('/api/cards', cards);
  assert.equal(status, 200, body.error);
  assert.deepEqual(body.cards, cards);
  await h.restartServer();
  h.at(`${MONDAY} 13:00`);
  const { settings } = await h.next();
  assert.deepEqual(settings.card, { greeting: 'Hello <b>Wilhelmina</b>', signature: 'Your friends at the lamp shop' });
  assert.equal(settings.upNextMs, 0);
  assert.equal(settings.welcomeMs, 150_000);
});

test('a card takes 80 characters and 5 minutes at most', async (t) => {
  const h = await home(t);
  const { cards, limits } = (await h.get('/api/settings')).body;
  assert.deepEqual(limits, { letters: 80, minutes: 5 });
  assert.equal(cards.breakMinutes, 3);
  assert.equal(cards.welcomeMinutes, 1);
  for (const wrong of [
    { signature: 'x'.repeat(81) },
    { morning: 7 },
    { breakMinutes: 6 },
    { breakMinutes: -1 },
    { welcomeMinutes: '2' },
    { welcomeMinutes: null },
  ]) {
    assert.equal((await h.post('/api/cards', { ...cards, ...wrong })).status, 400, JSON.stringify(wrong));
  }
  assert.equal((await h.post('/api/cards', { ...cards, signature: 'x'.repeat(80) })).status, 200);
});
