// The page in a real browser: what the person who makes the schedule clicks and reads.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { browse, noBrowser } from './harness/browser.ts';
import type { Page } from './harness/browser.ts';
import { KEY } from './harness/hub.ts';
import { FERRY, home, LAMPS, number, until } from './harness/index.ts';

const skip = noBrowser;

const count = (page: Page, selector: string): Promise<number> =>
  page.run(`document.querySelectorAll(${JSON.stringify(selector)}).length`);

/** Waits until so many blocks are drawn: the page tells what was done a moment before it has the new schedule. */
const blocks = (page: Page, many: number, kind = ''): Promise<unknown> =>
  until(async () => (await count(page, `.block${kind}`)) === many);

/** Clicks what has no text of its own, once it is there. */
const press = (page: Page, selector: string): Promise<unknown> =>
  until(() =>
    page.run(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      element?.click();
      return element !== null;
    })()`),
  );

test('from the page alone: the link, a show, its check and its block, and then the TV plays it', { skip }, async (t) => {
  const h = await home(t);
  const page = await browse(t, h.url);
  await page.shows('No install link yet.');
  await page.shows('Week of March 2 to 8');

  await page.fill('link', 'hello');
  await page.click('Save');
  await page.shows('That is not an install link.');
  await page.fill('link', h.hub.link);
  await page.click('Save');
  await page.shows('Saved.');
  await page.shows(h.hub.host);
  assert.ok(!(await page.run('document.documentElement.outerHTML')).includes(KEY));

  // A click on a free time opens the form with that time filled in.
  await press(page, '[data-date="2026-03-02"] [title="Add a show at 9:30 AM"]');
  await page.fill('show', 'lamp');
  await page.click('Search');
  await page.click('The Lamp Makers (1974)');
  await page.shows('5 episodes of about 22 minutes.');
  const filled = await page.run(
    `['date', 'start', 'end'].map((name) => document.querySelector('[name=' + name + ']').value)`,
  );
  assert.deepEqual(filled, ['2026-03-02', '09:30', '10:30']);
  await page.click('Check its next episode');
  await page.shows('Season 1, episode 1: Codename: Kaiju came up with a video for it.');
  await page.fill('start', '09:00');
  await page.fill('end', '21:30');
  await page.click('Add to the schedule');
  await page.shows('Added: The Lamp Makers, Monday, March 2, 9:00 AM to 9:30 PM.');
  assert.equal(await count(page, 'dialog[open]'), 0);
  await blocks(page, 1);

  await h.restartServer();
  await page.open(h.url);
  await blocks(page, 1);
  h.at('2026-03-02 09:00');
  assert.equal(number(await h.play(null, true)), '1x1');
  assert.deepEqual(page.errors, []);
});

test('a block is changed and taken off on the page, and what is refused is said in the form', { skip }, async (t) => {
  const h = await home(t);
  await h.block(FERRY, '2026-03-03', '12:00-13:00');
  await h.block(LAMPS, '2026-03-03', '09:00-10:00');
  const page = await browse(t, h.url);

  await until(() => page.run(`(() => {
    const block = [...document.querySelectorAll('.block button')].find(({ textContent }) => textContent.includes('Ferry Lane'));
    block?.focus();
    block?.click();
    return block !== undefined;
  })()`));
  await page.shows('Season 1, episode 3: Ferry Lane 1x3');
  await page.fill('start', '09:30');
  await page.click('Save', 'dialog');
  await page.shows('The Lamp Makers is on from 9:00 AM to 10:00 AM already.');
  await page.fill('start', '10:00');
  await press(page, '[name=mustSee]');
  await page.click('Save', 'dialog');
  await page.shows('Saved: Ferry Lane, Tuesday, March 3, 10:00 AM to 1:00 PM.');
  await page.shows('★ Ferry Lane');
  // Whoever works with the keyboard goes on from there.
  assert.match(await page.run('document.activeElement.textContent'), /Ferry Lane/);

  // The show that was used last is offered first.
  await press(page, '#add-2026-03-04');
  await until(() => page.run(`document.querySelector('dialog select')?.value === '${FERRY.id}'`));
  await page.click('Cancel');

  await page.click(/^The Lamp Makers/);
  await page.click('Take it off');
  await page.shows('The Lamp Makers is off the schedule on Tuesday, March 3.');
  await blocks(page, 1);
  assert.deepEqual(page.errors, []);
});

test('Copy Day and Copy Week on the page say first what they take off', { skip }, async (t) => {
  const h = await home(t);
  await h.block(LAMPS, '2026-03-03', '09:00-10:00');
  await h.block(FERRY, '2026-03-04', '20:00-21:00');
  const page = await browse(t, h.url);

  await press(page, '#copy-2026-03-03');
  await press(page, 'dialog input[value="2026-03-04"]');
  await press(page, 'dialog input[value="2026-03-05"]');
  await page.click('Copy', 'dialog');
  await page.shows('This takes off 1 block first:');
  await page.shows('8:00 PM to 9:00 PM: Ferry Lane');
  await page.click('Take them off and copy');
  await page.shows('Copied to Wednesday, March 4 and Thursday, March 5: 2 blocks.');
  await blocks(page, 3);

  await page.click('Copy Week…');
  await press(page, 'dialog input[value="2026-03-09"]');
  await press(page, 'dialog input[value="2026-03-16"]');
  await page.click('Copy', 'dialog');
  await page.shows('Copied to the week of March 9 to 15 and the week of March 16 to 22: 6 blocks.');
  assert.equal((await h.get('/api/blocks')).body.blocks.length, 9);

  await page.click('Month');
  await page.shows('March 2026');
  await page.shows('3 of 7 days filled');
  assert.deepEqual(page.errors, []);
});

test('Lock In on the page tells how far it is, and marks what is there and what is not', { skip }, async (t) => {
  const h = await home(t, { checkPauseMs: 600_000, retryMs: 20 });
  await h.connect();
  for (const episode of [1, 2, 3, 4]) h.hub.episode(`tt0000002:1:${episode}`, 'empty');
  await h.block(LAMPS, '2026-03-03', '09:00-10:00');
  await h.block(FERRY, '2026-03-03', '22:00-01:00');
  const page = await browse(t, h.url);
  await page.shows('Until 1:00 AM: Ferry Lane');
  await page.click('Lock In this week');
  // An hour has 3 episodes and three hours have 8.
  await page.shows('Locking in: 1 of 11 checked. About 2 hours left.');

  await page.shows('Pace of Lock In: 600 seconds of rest after a check');
  await press(page, '.lock-in summary');
  await page.fill('pauseSeconds', '0');
  await page.click('Save the pace');
  await page.shows('✗ Ferry Lane Nothing to play');
  await page.shows('1 block here has nothing to play for now. It is looked at again by itself, next on Monday, March 2 at 9:00 AM.');
  await blocks(page, 1, '.locked');
  assert.equal(await count(page, '.block.locked .episode .good'), 3);
  assert.equal((await h.get('/api/blocks')).body.lockIn.running, false);
  await page.click(/Ferry Lane/);
  await page.shows('It is looked at again by itself on Monday, March 2 at 9:00 AM.');
  await page.click('Cancel');
  await page.click('Day');
  await page.click('›');
  await page.shows('Season 1, episode 1: The Lamp Makers 1x1');
  assert.deepEqual(page.errors, []);
});
