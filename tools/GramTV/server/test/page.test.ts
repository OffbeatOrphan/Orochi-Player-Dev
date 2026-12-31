import assert from 'node:assert/strict';
import { test } from 'node:test';

import { browse, noBrowser } from './harness/browser.ts';
import { KEY } from './harness/hub.ts';
import { home, number } from './harness/index.ts';

test('from the page alone: the link, a show, its check and its block, and then the TV plays it', { skip: noBrowser }, async (t) => {
  const h = await home(t);
  h.hub.episode('tt0000001:1:2', 'empty');
  const page = await browse(t, h.url);
  await page.shows('No install link yet.');
  await page.shows('Nothing is on yet.');

  await page.fill('link', 'hello');
  await page.click('Save');
  await page.shows('That is not an install link.');
  await page.fill('link', h.hub.link);
  await page.click('Save');
  await page.shows('Saved.');
  await page.shows(h.hub.host);
  assert.ok(!(await page.run('document.documentElement.outerHTML')).includes(KEY));

  await page.fill('show', 'lamp');
  await page.click('Search');
  await page.click('The Lamp Makers (1974)');
  await page.click('Check');
  await page.shows('Codename: Kaiju has something to play for it.');
  await page.fill('episode', '1');
  await page.click('Check');
  await page.shows('Codename: Kaiju has nothing to play for it.');

  await page.fill('start', '09:00');
  await page.fill('end', '21:30');
  await page.click('Add to the schedule');
  await page.shows('Today, Monday, March 2');
  await page.shows('9:00 AM to 9:30 PM: The Lamp Makers (1974)');
  await page.click('Add to the schedule');
  await page.shows('The Lamp Makers is on from 9:00 AM to 9:30 PM already.');
  if (process.env.PICTURE) await page.picture(process.env.PICTURE);

  await h.restartServer();
  await page.open(h.url);
  await page.shows('9:00 AM to 9:30 PM: The Lamp Makers (1974)');
  h.at('2026-03-02 09:00');
  assert.equal(number(await h.play(null, true)), '1x1');
  assert.deepEqual(page.errors, []);
});
