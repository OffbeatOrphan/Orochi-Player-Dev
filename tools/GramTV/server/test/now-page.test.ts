// The Now Playing bar and the settings of the TV in a real browser, while a stand-in of the TV plays.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { browse, noBrowser } from './harness/browser.ts';
import { FERRY, GARDEN, HARBOR, home, LAMPS, until } from './harness/index.ts';
import { StandInTv } from './harness/tv.ts';

const MONDAY = '2026-03-02';
const MINUTE = 60_000;

test('the bar follows the TV by itself, and its three buttons reach it', { skip: noBrowser }, async (t) => {
  const h = await home(t, { heartbeatMs: 100 });
  await h.connect();
  await h.comfort({ overnight: HARBOR, backup: GARDEN });
  await h.block(LAMPS, MONDAY, '09:00-12:00');
  h.at(`${MONDAY} 09:10`);
  const page = await browse(t, h.url);
  await page.shows('The TV has not said anything yet.');

  const tv = new StandInTv(h);
  t.after(() => tv.turnOff());
  tv.turnOn();
  await page.shows('The TV has been on since 9:10 AM.');
  await page.shows('The Lamp Makers, season 1, episode 1: The Lamp Makers 1x1');
  await tv.reaches(12 * MINUTE);
  await page.shows('12 of 30 minutes.');
  await page.shows('No problems so far.');

  await page.click('Skip Episode');
  await page.shows('Skip Episode: asked for at 9:10 AM. The TV did it at 9:10 AM.');
  await page.shows('The Lamp Makers, season 1, episode 2');

  await page.click('Turn subtitles off');
  await until(() => !tv.subtitlesOn);
  await page.shows('Subtitles off: asked for at 9:10 AM. The TV did it at 9:10 AM.');
  await page.click('Turn subtitles on');
  await until(() => tv.subtitlesOn);

  await page.click('Switch Now');
  await page.shows('The TV has the right show already.');
  await h.block(FERRY, MONDAY, '12:00-13:00');
  // The TV plays past the end of the block, and somebody wants the next show at once.
  h.at(`${MONDAY} 12:01`);
  await page.shows('The TV has been on since 12:01 PM.');
  await page.click('Switch Now');
  await page.shows('Switch Now: asked for at 12:01 PM. The TV did it at 12:01 PM.');
  await page.shows('Ferry Lane, season 1, episode 1');

  await tv.over('the picture stood still');
  await page.shows('Last problem, 12:01 PM: Ferry Lane, season 1, episode 1. The picture stood still.');
  await tv.over('the sound stopped');
  await page.shows('The sound stopped.');
  assert.ok(!(await page.text()).includes('episode 1. The picture stood still.'));
  await page.run('document.querySelector("#problems summary").click()');
  await page.shows('episode 1. The picture stood still.');
  if (process.env.PICTURE) await page.picture(process.env.PICTURE);

  await tv.turnOff();
  h.at('2026-03-03 07:00');
  await page.shows('The TV has been asleep since Monday, March 2, 12:01 PM.');
  assert.equal(await page.run('[...document.querySelectorAll("#now button")].slice(0, 2).every((button) => button.disabled)'), true);

  await h.stopServer();
  await page.shows('GramTV’s server did not answer.');
  assert.deepEqual(page.errors, []);
});

test('the fallback shows and the cards are set on the page, and the TV gets them', { skip: noBrowser }, async (t) => {
  const h = await home(t);
  await h.connect();
  const page = await browse(t, h.url);
  await page.shows('None is chosen, so the TV may have nothing to play.');
  const inside = (script: string) => page.run(`{ const place = document.querySelector('#overnight'); ${script} }`);
  await until(() => inside(`const found = place.querySelector('button'); found?.click(); found !== null`));
  await inside(`place.querySelector('input').value = 'harbor'; place.querySelector('form').requestSubmit()`);
  await page.click('Harbor Nights (1981)');
  await page.shows('Saved.');
  assert.equal((await h.play(null, true)).show, 'Harbor Nights');

  await page.fill('morning', 'Good morning, Wilhelmina!');
  await page.fill('signature', '<i>The lamp shop</i>');
  await page.fill('breakMinutes', '0');
  await page.click('Save the cards');
  await until(async () => (await h.next()).settings.upNextMs === 0);
  assert.deepEqual((await h.next()).settings.card, { greeting: 'Good morning, Wilhelmina!', signature: '<i>The lamp shop</i>' });

  await page.open(h.url);
  await page.shows('Harbor Nights (1981)');
  assert.equal(await page.run(`document.querySelector('[name=signature]').value`), '<i>The lamp shop</i>');
  if (process.env.PICTURE_SETTINGS) await page.picture(process.env.PICTURE_SETTINGS);
  await page.click('None');
  await until(async () => (await h.get('/api/settings')).body.comfort.overnight === null);
  assert.deepEqual(page.errors, []);
});
