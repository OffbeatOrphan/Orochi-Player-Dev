// The page in a real browser: what the person who makes the schedule clicks and reads.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { browse, noBrowser } from './harness/browser.ts';
import type { Page } from './harness/browser.ts';
import { KEY } from './harness/hub.ts';
import { FERRY, GARDEN, HARBOR, home, LAMPS, number, until } from './harness/index.ts';
import type { Home, Json } from './harness/index.ts';
import { StandInTv } from './harness/tv.ts';

const skip = noBrowser;
const TUESDAY = '2026-03-03';
const MINUTE = 60_000;

const count = (page: Page, selector: string): Promise<number> =>
  page.run(`document.querySelectorAll(${JSON.stringify(selector)}).length`);

/** Clicks what has no text of its own, once it is there. */
const press = (page: Page, selector: string): Promise<unknown> =>
  until(() =>
    page.run(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      element?.click();
      return element !== null;
    })()`),
  );

/** Types in the search box, and leaves it to the page to search. */
const type = (page: Page, words: string): Promise<unknown> =>
  page.run(`{
    const box = document.querySelector('#search');
    box.focus();
    box.value = ${JSON.stringify(words)};
    box.dispatchEvent(new Event('input', { bubbles: true }));
  }`);

/** Clicks the poster of a show in the sheet that is open. */
const poster = (page: Page, { id }: { id: string }): Promise<unknown> =>
  until(() =>
    page.run(`(() => {
      const card = [...document.querySelectorAll('#found .card')].find((card) => card.dataset.id === '${id}' && card.offsetParent);
      card?.click();
      return card !== undefined;
    })()`),
  );

async function key(page: Page, key: string, code = key, windowsVirtualKeyCode = 0, modifiers = 0): Promise<void> {
  const text = key === 'Enter' ? '\r' : undefined;
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode, modifiers, text });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode, modifiers });
}

async function click(page: Page, x: number, y: number): Promise<void> {
  for (const type of ['mousePressed', 'mouseReleased']) {
    await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  }
}

/** A click of the real mouse in the middle of something: only that is a click beside something else. */
async function mouse(page: Page, selector: string): Promise<void> {
  const { x, y } = await until(() =>
    page.run(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      element?.scrollIntoView({ block: 'center' });
      const box = element?.getBoundingClientRect();
      return box && { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    })()`),
  );
  await click(page, x, y);
}

/** The schedule on the server, each block as `2026-03-03 09:00-10:00 Ferry Lane`. */
async function schedule(h: Home): Promise<string[]> {
  const { blocks } = (await h.get('/api/blocks')).body;
  return blocks.map(({ date, start, end, show }: Json) => `${date} ${start}-${end} ${show}`);
}

const becomes = (h: Home, wanted: string[]): Promise<unknown> =>
  until(async () => JSON.stringify(await schedule(h)) === JSON.stringify(wanted)).catch(async () =>
    assert.deepEqual(await schedule(h), wanted),
  );

test('while somebody types, posters come; the keys walk them, and Enter takes the first', { skip }, async (t) => {
  const h = await home(t);
  const page = await browse(t, h.url);
  await page.shows('Nothing is on this week yet');
  assert.equal(await page.run('document.activeElement.id'), 'search');
  await type(page, 'e');
  await until(async () => (await count(page, '#found .card')) >= 3);
  // The space of a poster is kept before it comes, and the name stands there when none does.
  assert.ok(await page.run(`document.querySelector('#found .poster').getBoundingClientRect().height > 200`));
  await key(page, 'ArrowDown');
  await key(page, 'ArrowRight');
  assert.equal(await page.run(`[...document.querySelectorAll('#found .card')].indexOf(document.activeElement)`), 1);
  await key(page, 'ArrowLeft');
  await key(page, 'ArrowLeft');
  assert.equal(await page.run('document.activeElement.id'), 'search');

  await type(page, 'zzz');
  await page.shows('Nothing found for “zzz”.');
  // Enter waits for the answer to what was typed, not for what was found before.
  await type(page, 'ferry');
  await key(page, 'Enter', 'Enter', 13);
  await page.shows('4 episodes of about 22 minutes');
  assert.equal(await page.run(`document.querySelector('#panel h2').textContent`), 'Ferry Lane');
  assert.equal(await page.run(`document.querySelector('#found').hidden`), true);
  assert.deepEqual(page.errors, []);
});

test('a show is put on several days with a few clicks, the next one after it, and a taken time offers a free one', { skip }, async (t) => {
  const h = await home(t);
  const page = await browse(t, h.url);
  await page.shows('Nothing is on this week yet');
  await type(page, 'ferry');
  await poster(page, FERRY);
  await page.click('Weekdays', '#panel');
  // One episode in half an hour is what it begins with.
  await page.shows('1 episode, until 9:30 AM.');
  await page.click('2 hours', '#panel');
  await page.shows('About 5 episodes, until 11:00 AM.');
  assert.equal(await count(page, '.ghost'), 5);
  await page.click('Add to Monday to Friday, 9:00 AM to 11:00 AM');
  await page.shows('Added: Ferry Lane, Monday to Friday, 9:00 to 11:00 AM.');
  const days = ['02', '03', '04', '05', '06'].map((day) => `2026-03-${day} 09:00-11:00 Ferry Lane`);
  await becomes(h, days);

  // The days and the length are those of the last show, and the time is the first free one.
  await type(page, 'lamp');
  await key(page, 'Enter', 'Enter', 13);
  await until(() => page.run(`document.querySelector('#panel .main-button').textContent === 'Add to Monday to Friday, 11:00 AM to 1:00 PM'`));
  await page.fill('start', '10:00');
  await page.shows('Ferry Lane is on then: Monday, 9:00 to 11:00 AM.');
  await page.click(/^Add to/, '#panel');
  assert.equal((await schedule(h)).length, 5);
  await page.click('Start at 11:00 AM instead');
  await page.click('Tue', '#panel');
  await page.click('Add to Monday, Wednesday, Thursday and Friday, 11:00 AM to 1:00 PM');
  await page.shows('Added: The Lamp Makers, Monday, Wednesday, Thursday and Friday');
  await until(async () => (await schedule(h)).length === 9);

  await page.click('Undo');
  await becomes(h, days);
  // Ctrl+Z goes on from there.
  await page.shows('Undone.');
  await key(page, 'z', 'KeyZ', 90, 2);
  await becomes(h, []);
  assert.deepEqual(page.errors, []);
});

test('a click on a free time asks only for the show, and with a show picked every click puts it there', { skip }, async (t) => {
  const h = await home(t);
  await h.block(LAMPS, TUESDAY, '11:00-12:00');
  const page = await browse(t, h.url);
  await press(page, `[data-date="${TUESDAY}"] [title="Put a show here, at 10:30 AM"]`);
  await page.shows('What is on Tuesday at 10:30 AM?');
  await poster(page, LAMPS);
  // Only as long as there is room.
  await becomes(h, [`${TUESDAY} 10:30-11:00 The Lamp Makers`, `${TUESDAY} 11:00-12:00 The Lamp Makers`]);

  await type(page, 'ferry');
  await poster(page, FERRY);
  await page.shows('Or click or drag in the week, as often as you like.');
  await mouse(page, `[data-date="2026-03-04"] [title="Put a show here, at 9:00 AM"]`);
  await until(async () => (await schedule(h)).length === 3);
  await mouse(page, `[data-date="2026-03-05"] [title="Put a show here, at 9:00 AM"]`);
  await becomes(h, [
    `${TUESDAY} 10:30-11:00 The Lamp Makers`,
    `${TUESDAY} 11:00-12:00 The Lamp Makers`,
    '2026-03-04 09:00-09:30 Ferry Lane',
    '2026-03-05 09:00-09:30 Ferry Lane',
  ]);
  assert.equal(await page.run(`document.querySelector('#panel').hidden`), false);
  await key(page, 'Escape', 'Escape', 27);
  assert.equal(await page.run(`document.querySelector('#panel').hidden`), true);
  assert.deepEqual(page.errors, []);
});

test('everything about a block counts at once, on its day or on all days that are the same', { skip }, async (t) => {
  const h = await home(t);
  const block = await h.block(FERRY, TUESDAY, '12:00-13:00');
  await h.block(LAMPS, TUESDAY, '09:00-10:00');
  const page = await browse(t, h.url);
  await press(page, `#block-${block.id}`);
  await page.shows('Not locked in');
  await page.click('Thu', '#panel');
  await becomes(h, [`${TUESDAY} 09:00-10:00 The Lamp Makers`, `${TUESDAY} 12:00-13:00 Ferry Lane`, '2026-03-05 12:00-13:00 Ferry Lane']);
  await page.click('All 2 days', '#panel');
  await page.click('2 hours', '#panel');
  await becomes(h, [`${TUESDAY} 09:00-10:00 The Lamp Makers`, `${TUESDAY} 12:00-14:00 Ferry Lane`, '2026-03-05 12:00-14:00 Ferry Lane']);

  await page.click('Only Tuesday', '#panel');
  await page.fill('start', '09:30');
  await page.shows('The Lamp Makers is on then: Tuesday, 9:00 to 10:00 AM.');
  await page.click('Start at 10:00 AM instead');
  await becomes(h, [`${TUESDAY} 09:00-10:00 The Lamp Makers`, `${TUESDAY} 10:00-12:00 Ferry Lane`, '2026-03-05 12:00-14:00 Ferry Lane']);
  await page.click('Must-watch', '#panel');
  await until(async () => (await h.get('/api/blocks')).body.blocks[1].mustSee === true);

  await page.click('Another show', '#panel');
  await page.shows('What is on instead of Ferry Lane?');
  await type(page, 'garden');
  await poster(page, GARDEN);
  await page.shows('Garden Hour is on instead of Ferry Lane.');
  await until(async () => (await schedule(h))[1] === `${TUESDAY} 10:00-12:00 Garden Hour`);

  await press(page, `#block-${block.id}`);
  await page.click('Take it off', '#panel');
  await page.shows('Taken off: Garden Hour, Tuesday.');
  await until(async () => (await schedule(h)).length === 2);
  await page.click('Undo');
  await until(async () => (await schedule(h)).length === 3);
  assert.deepEqual(page.errors, []);
});

/** Where a time of a day is on the screen. */
const spot = (page: Page, date: string, time: string): Promise<{ x: number; y: number }> =>
  page.run(`(() => {
    const line = document.querySelector('.line[data-date="${date}"]');
    const box = line.getBoundingClientRect();
    const [hour, minute] = '${time}'.split(':').map(Number);
    return { x: box.x + box.width / 2, y: box.y + ((hour * 60 + minute - line.dataset.from) / 60 / line.dataset.hours) * box.height };
  })()`);

/** The mouse goes down at the first place, by the others, and is let go at the last. */
async function pull(page: Page, places: { x: number; y: number }[], end = 'mouseReleased'): Promise<void> {
  const go = (type: string, { x, y }: { x: number; y: number }, buttons: number) =>
    page.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !buttons ? 'none' : 'left', buttons, clickCount: 1 });
  await go('mouseMoved', places[0]!, 0);
  await go('mousePressed', places[0]!, 1);
  for (const place of places.slice(1)) await go('mouseMoved', place, 1);
  if (end) await go(end, places.at(-1)!, 0);
}

test('a block is dragged to another time and day, and its lower edge makes it longer or shorter', { skip }, async (t) => {
  const h = await home(t);
  const block = await h.block(FERRY, TUESDAY, '09:00-10:00');
  await h.block(LAMPS, TUESDAY, '14:00-14:25');
  const page = await browse(t, h.url);
  await until(async () => (await count(page, '.block')) === 2);
  const at = (date: string, time: string) => spot(page, date, time);
  // The afternoon would be behind what is said at the bottom.
  await page.run('scrollTo(0, 150)');
  const other = `${TUESDAY} 14:00-14:25 The Lamp Makers`;

  // It is held in its middle, so it begins half an hour before the mouse, and it goes by half hours.
  await pull(page, [await at(TUESDAY, '09:30'), await at(TUESDAY, '10:30'), await at('2026-03-05', '12:38')]);
  await page.shows('Moved: Ferry Lane, Thursday, 12:00 to 1:00 PM.');
  await becomes(h, [other, '2026-03-05 12:00-13:00 Ferry Lane']);
  assert.equal(await page.run(`document.querySelector('#panel').hidden`), true);

  // Where another one is it goes back, and with Esc too.
  await pull(page, [await at('2026-03-05', '12:30'), await at(TUESDAY, '14:30')]);
  await page.shows('Another show is on there already.');
  await pull(page, [await at('2026-03-05', '12:30'), await at('2026-03-06', '12:30')], '');
  assert.equal(await count(page, '.ghost'), 1);
  await key(page, 'Escape', 'Escape', 27);
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...(await at('2026-03-06', '12:30')), button: 'left', clickCount: 1 });
  assert.equal(await count(page, '.ghost'), 0);
  await becomes(h, [other, '2026-03-05 12:00-13:00 Ferry Lane']);

  // Its edge goes by half hours too, never to nothing, and not over the next one.
  await pull(page, [await at('2026-03-05', '12:59'), await at('2026-03-05', '13:30'), await at('2026-03-05', '14:22')]);
  await page.shows('Saved: Ferry Lane, Thursday, 12:00 to 2:30 PM.');
  await becomes(h, [other, '2026-03-05 12:00-14:30 Ferry Lane']);
  await pull(page, [await at('2026-03-05', '14:29'), await at('2026-03-05', '13:30'), await at('2026-03-05', '11:00')]);
  await page.shows('Saved: Ferry Lane, Thursday, 12:00 to 12:30 PM.');
  await becomes(h, [other, '2026-03-05 12:00-12:30 Ferry Lane']);

  // Near the end of another one it begins right there.
  await pull(page, [await at('2026-03-05', '12:15'), await at('2026-03-04', '13:00'), await at(TUESDAY, '14:46')]);
  await page.shows('Moved: Ferry Lane, Tuesday, 2:25 to 2:55 PM.');
  await becomes(h, [other, `${TUESDAY} 14:25-14:55 Ferry Lane`]);
  assert.equal((await h.get('/api/blocks')).body.blocks[1].id, block.id);
  await page.click('Undo');
  await becomes(h, [other, '2026-03-05 12:00-12:30 Ferry Lane']);
  await page.shows('Undone.');

  // A click without a move still opens it.
  await mouse(page, `#block-${block.id}`);
  await page.shows('4 episodes of about 22 minutes');
  // So does one on another block, which closes this one first.
  await mouse(page, '.block button:not(.editing button)');
  await page.shows('5 episodes of about 22 minutes');
  assert.deepEqual(page.errors, []);
});

test('shows are taken off with the cross, with a key, several at once, and one show everywhere', { skip }, async (t) => {
  const h = await home(t);
  const ferry = await h.block(FERRY, TUESDAY, '09:00-10:00');
  const lamps = await h.block(LAMPS, TUESDAY, '10:00-11:00');
  const later = await h.block(LAMPS, '2026-03-05', '10:00-11:00');
  await h.block(FERRY, '2026-03-06', '09:00-10:00');
  const all = await schedule(h);
  const page = await browse(t, h.url);
  await until(async () => (await count(page, '.block')) === 4);
  const undo = async () => {
    await page.click('Undo');
    await page.shows('Undone.');
    await becomes(h, all);
  };

  // The cross is there while the mouse is on the block.
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...(await spot(page, TUESDAY, '09:30')) });
  await mouse(page, '.block:hover .off');
  await page.shows('Taken off: Ferry Lane, Tuesday, 9:00 AM.');
  assert.equal((await schedule(h)).length, 3);
  await undo();

  await mouse(page, `#block-${ferry.id}`);
  await key(page, 'Delete', 'Delete', 46);
  await page.shows('Taken off: Ferry Lane, Tuesday, 9:00 AM.');
  assert.equal(await page.run(`document.querySelector('#panel').hidden`), true);
  await undo();

  // In a field the key only changes what is typed.
  await mouse(page, `#block-${lamps.id}`);
  await page.run(`document.querySelector('#panel [name=start]').focus()`);
  await key(page, 'Backspace', 'Backspace', 8);
  assert.equal((await schedule(h)).length, 4);
  await key(page, 'Escape', 'Escape', 27);

  // With Shift there are more of them.
  const shiftClick = async (date: string, time: string) => {
    const place = await spot(page, date, time);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await page.send('Input.dispatchMouseEvent', { type, ...place, button: 'left', clickCount: 1, modifiers: 8 });
    }
  };
  await mouse(page, `#block-${lamps.id}`);
  await shiftClick(later.date, '10:30');
  await page.shows('2 blocks selected');
  await shiftClick(TUESDAY, '09:30');
  await page.shows('3 blocks selected');
  await shiftClick(TUESDAY, '09:30');
  await page.shows('2 blocks selected');
  await key(page, 'Backspace', 'Backspace', 8);
  await page.shows('Taken off: 2 blocks.');
  assert.deepEqual(await schedule(h), all.filter((block) => block.includes('Ferry')));
  await undo();

  await mouse(page, `#block-${ferry.id}`);
  await press(page, '.everywhere summary');
  await page.click('From now on, for good');
  await page.shows('Ferry Lane is off for good.');
  assert.deepEqual(await schedule(h), all.filter((block) => block.includes('Lamp')));
  await undo();
  assert.deepEqual(page.errors, []);
});

test('a picked show is painted over free time, and a poster is dropped on the week', { skip }, async (t) => {
  const h = await home(t);
  await h.block(FERRY, '2026-03-06', '10:00-10:30');
  const page = await browse(t, h.url);
  await until(async () => (await count(page, '.block')) === 1);
  const at = (date: string, time: string) => spot(page, date, time);
  await type(page, 'garden');
  await poster(page, GARDEN);
  await page.shows('1 episode, until');
  // Block after block, around what is there, and on to the next day. One Undo takes all of it back.
  const down = [];
  for (const time of ['09:10', '09:20', '09:40', '10:10', '10:40']) down.push(await at('2026-03-06', time));
  await pull(page, [...down, await at('2026-03-07', '10:40')]);
  await page.shows('Added: Garden Hour, 4 times.');
  const painted = [
    '2026-03-06 09:00-09:30 Garden Hour',
    '2026-03-06 09:30-10:00 Garden Hour',
    '2026-03-06 10:00-10:30 Ferry Lane',
    '2026-03-06 10:30-11:00 Garden Hour',
    '2026-03-07 10:30-11:00 Garden Hour',
  ];
  await becomes(h, painted);
  // The show stays picked, and its poster goes with the pointer.
  assert.equal(await page.run(`document.querySelector('#carried').hidden`), false);
  await page.click('Undo');
  await becomes(h, ['2026-03-06 10:00-10:30 Ferry Lane']);
  await page.shows('Undone.');
  await key(page, 'Escape', 'Escape', 27);
  assert.equal(await page.run(`document.querySelector('#panel').hidden`), true);

  await type(page, 'harbor');
  await until(async () => (await count(page, '#found .card')) === 1);
  const card = await page.run(`(({ x, y, width }) => ({ x: x + width / 2, y: y + 150 }))(document.querySelector('#found .card').getBoundingClientRect())`);
  await pull(page, [card, await at('2026-03-04', '08:20'), await at('2026-03-04', '09:10')]);
  await page.shows('Added: Harbor Nights, Wednesday, 9:00 to 9:30 AM.');
  assert.equal(await page.run(`document.querySelector('#found').hidden`), true);
  assert.equal(await page.run(`document.querySelector('#carried').hidden`), true);

  // One of the shelf too, and beside the week it is let go of without a trace.
  await until(async () => (await count(page, '#shelf .card')) === 3);
  const own = await page.run(`(({ x, y }) => ({ x: x + 20, y: y + 120 }))(document.querySelector('#shelf .card').getBoundingClientRect())`);
  await pull(page, [own, await at('2026-03-04', '10:10'), { x: own.x, y: own.y + 200 }]);
  await pull(page, [own, await at('2026-03-04', '10:10')]);
  await until(async () => (await schedule(h)).includes('2026-03-04 10:00-10:30 Harbor Nights'));
  assert.equal((await schedule(h)).length, 3);
  assert.deepEqual(page.errors, []);
});

test('what opened closes with Esc, with its X and with a click beside it, which does nothing else', { skip }, async (t) => {
  const h = await home(t);
  const block = await h.block(FERRY, TUESDAY, '12:00-13:00');
  const page = await browse(t, h.url);
  const isOpen = (id: string) => page.run(`!document.querySelector('${id}').hidden`);
  const free = `[data-date="2026-03-05"] [title="Put a show here, at 3:00 PM"]`;
  const panel = () => press(page, `#block-${block.id}`);

  await panel();
  await until(() => isOpen('#panel'));
  await mouse(page, free);
  assert.equal(await isOpen('#panel'), false);
  assert.equal(await isOpen('#found'), false);
  await mouse(page, free);
  await until(() => isOpen('#found'));
  // Beside the sheet, in the dark.
  await click(page, 6, 600);
  assert.equal(await isOpen('#found'), false);
  await type(page, 'lamp');
  await until(() => isOpen('#found'));
  await key(page, 'Escape', 'Escape', 27);
  assert.equal(await isOpen('#found'), false);
  assert.equal(await page.run(`document.querySelector('#search').value`), '');
  await panel();
  await press(page, '#panel .close');
  assert.equal(await isOpen('#panel'), false);
  assert.equal((await schedule(h)).length, 1);
  assert.deepEqual(page.errors, []);
});

test('Build my week: from an empty page to a full week, and the same shows are there the next time', { skip }, async (t) => {
  const h = await home(t);
  const page = await browse(t, h.url);
  await page.click('Build my week', '#schedule');
  await page.shows('Pick the shows for the week');
  await page.shows('No safety net yet');
  for (const [words, show] of [['ferry', FERRY], ['lamp', LAMPS], ['garden', GARDEN], ['harbor', HARBOR]] as const) {
    await type(page, words);
    await poster(page, show);
    await until(async () => (await count(page, `#clock-${show.id}`)) === 1);
  }
  await press(page, `#clock-${FERRY.id}`);
  await until(() =>
    page.run(`(() => {
      const time = document.querySelector('#time-${FERRY.id}');
      if (time) { time.value = '18:00'; time.dispatchEvent(new Event('change')); }
      return time !== null;
    })()`),
  );
  await press(page, `#star-${HARBOR.id}`);
  await press(page, `#ring-${LAMPS.id}`);
  await page.shows('The Lamp Makers is in the safety net.');
  assert.ok(!(await page.text()).includes('No safety net yet'));

  await page.click('Show me the week');
  await page.shows('How about this week?');
  const proposed = (): Promise<string[]> =>
    page.run(`[...document.querySelectorAll('[data-date="${TUESDAY}"] .proposed button')].map(({ title }) => title.split('.')[0])`);
  assert.ok((await proposed()).includes('Ferry Lane, 6:00 to 6:30 PM'), (await proposed()).join('\n'));
  assert.deepEqual(await schedule(h), []);
  const before = JSON.stringify(await proposed());
  await until(async () => {
    await page.click('Shuffle');
    return JSON.stringify(await proposed()) !== before;
  });
  // A click on a show puts another one there, on all days.
  const [first] = await proposed();
  await press(page, `[data-date="${TUESDAY}"] .proposed button`);
  await until(async () => (await proposed())[0] !== first);

  const wanted = await proposed();
  // It is offered to repeat every week, and here it is not wanted.
  await press(page, '[name=repeatNew]');
  await page.click('Put it on the schedule');
  await page.shows('Your week is on the schedule');
  const { blocks } = (await h.get('/api/blocks')).body;
  assert.equal(blocks.length, 7 * wanted.length);
  const mustWatch = blocks.filter(({ mustSee }: Json) => mustSee);
  assert.deepEqual(new Set(mustWatch.map(({ show, start }: Json) => `${show} ${start}`)), new Set(['Ferry Lane 18:00']));
  assert.equal(mustWatch.length, 7);

  // The next week begins with the same shows, and goes only where it is free.
  await h.block(GARDEN, '2026-03-10', '12:00-13:00');
  await page.open(h.url);
  await page.shows('March 2 to 8');
  await press(page, '#after');
  await page.shows('March 9 to 15');
  await page.click('Build my week', '.top-bar');
  await until(async () => (await count(page, '.tray li')) === 4);
  await page.click('Show me the week');
  await page.shows('Replace what is on this week');
  await page.click('Put it on the schedule');
  await until(async () => (await schedule(h)).filter((block) => block.startsWith('2026-03-10')).length > 5);
  assert.ok((await schedule(h)).includes('2026-03-10 12:00-13:00 Garden Hour'));
  assert.deepEqual(page.errors, []);
});

test('a week repeats every week, and a change counts for one week or from now on', { skip }, async (t) => {
  const h = await home(t);
  const page = await browse(t, h.url);
  await page.click('Build my week', '#schedule');
  await type(page, 'ferry');
  await poster(page, FERRY);
  await type(page, 'lamp');
  await poster(page, LAMPS);
  await until(async () => (await count(page, '.tray li')) === 2);
  await page.click('Show me the week');
  await page.shows('Repeat every week');
  await page.click('Put it on the schedule');
  await page.shows('Your week is on the schedule, and repeats every week.');
  const day = async (date: string) => (await schedule(h)).filter((block) => block.startsWith(date)).map((block) => block.slice(11));
  const usual = await day(TUESDAY);
  assert.ok(usual.length > 5);
  assert.deepEqual(await day('2026-03-31'), usual);
  assert.deepEqual(await day('2026-04-07'), []);
  assert.equal(await page.run(`document.querySelector('[name=repeat]').checked`), true);

  await press(page, `[data-date="${TUESDAY}"] .block button`);
  await page.click('Take it off', '#panel');
  await page.shows('Only this week.');
  await until(async () => (await day(TUESDAY)).length === usual.length - 1);
  assert.deepEqual(await day('2026-03-10'), usual);
  await page.click('From now on');
  await page.shows('It is so from now on, every week.');
  assert.deepEqual(await day('2026-03-10'), usual.slice(1));
  // One Undo for all of it, and one more for the whole week.
  await page.click('Undo');
  await until(async () => (await day('2026-03-10')).length === usual.length);
  assert.deepEqual(await day(TUESDAY), usual);
  await page.shows('Undone.');
  await key(page, 'z', 'KeyZ', 90, 2);
  await becomes(h, []);
  assert.equal((await h.get('/api/blocks')).body.repeat, null);

  // The switch at the week does the same for a week that was made by hand.
  await h.block(GARDEN, TUESDAY, '09:00-10:00');
  await page.open(h.url);
  // A script can click what is not in sight yet, a person cannot.
  await until(async () => (await count(page, '.block')) === 1);
  await press(page, '[name=repeat]');
  await page.shows('This week repeats now, every week.');
  assert.deepEqual(await day('2026-03-31'), ['09:00-10:00 Garden Hour']);
  await press(page, '[name=repeat]');
  await page.shows('The weeks do not repeat any more. What is on stays.');
  assert.deepEqual(await day('2026-03-31'), ['09:00-10:00 Garden Hour']);
  assert.deepEqual(page.errors, []);
});

test('the safety net is a life ring on a poster, or a poster that is added to its row', { skip }, async (t) => {
  const h = await home(t);
  const page = await browse(t, h.url);
  const net = async () => (await h.get('/api/settings')).body.safetyNet.map(({ name }: Json) => name);
  await page.shows('Pick a show that plays when nothing is scheduled');
  await press(page, '.add-poster');
  await page.shows('Pick a show for the safety net');
  await type(page, 'harbor');
  await poster(page, HARBOR);
  await page.shows('More are better: they take turns, and if one does not play, the next one steps in.');
  assert.deepEqual(await net(), ['Harbor Nights']);
  await type(page, 'ferry');
  await press(page, `#found .ring[data-id="${FERRY.id}"]`);
  await until(async () => (await net()).length === 2);
  await key(page, 'Escape', 'Escape', 27);
  await press(page, `[aria-label="Take Harbor Nights out of the safety net"]`);
  await page.shows('Harbor Nights is out of the safety net.');
  assert.deepEqual(await net(), ['Ferry Lane']);
  await page.click('Undo');
  await until(async () => (await net()).length === 2);
  // A star and a life ring say what they do, each its own.
  await until(async () => (await count(page, '#shelf .star')) === 2);
  const titles = await page.run(`['.star', '.ring'].map((mark) => document.querySelector('#shelf ' + mark).title)`);
  assert.match(titles[0], /^Favorite: /);
  assert.match(titles[1], /^Safety net: /);
  assert.deepEqual(page.errors, []);
});

test('a day or a week is copied over what is there, and Undo brings that back', { skip }, async (t) => {
  const h = await home(t);
  await h.block(LAMPS, TUESDAY, '09:00-10:00');
  await h.block(FERRY, '2026-03-04', '20:00-21:00');
  const page = await browse(t, h.url);
  const before = await schedule(h);

  await press(page, `#copy-${TUESDAY}`);
  await press(page, 'dialog input[value="2026-03-04"]');
  await press(page, 'dialog input[value="2026-03-05"]');
  await page.click('Copy', 'dialog');
  await page.shows('Copied to Wednesday, March 4 and Thursday, March 5. 1 block there went.');
  await becomes(h, [TUESDAY, '2026-03-04', '2026-03-05'].map((date) => `${date} 09:00-10:00 The Lamp Makers`));
  await page.click('Undo');
  await becomes(h, before);

  // The next week is ticked already.
  await page.click('Copy week…');
  await press(page, 'dialog input[value="2026-03-16"]');
  await page.click('Copy', 'dialog');
  await page.shows('Copied to the week of March 9 to 15 and the week of March 16 to 22.');
  assert.equal((await schedule(h)).length, 6);
  // It closes with a click beside it.
  await page.click('Copy week…');
  await until(async () => (await count(page, 'dialog input')) > 0);
  await click(page, 6, 600);
  await until(async () => (await count(page, 'dialog')) === 0);

  await page.click('Month');
  await page.shows('March 2026');
  await page.shows('2 of 7 days filled');
  assert.deepEqual(page.errors, []);
});

test('while Lock In works, it is seen what it looks for, which block that is for, and that every check counts', { skip }, async (t) => {
  const h = await home(t, { checkPauseMs: 0 });
  await h.connect();
  h.titles.show({ id: 'tt0000006', name: 'The Old Mill', year: '1950', seasons: [2, 2, 2] });
  h.hub.episode('tt0000006:1:1', 'empty');
  h.hub.episode('tt0000006:1:2', 'empty');
  const openMill = h.hub.hold('tt0000006:2:1');
  const openLamps = h.hub.hold('tt0000001:1:2');
  t.after(() => (openMill(), openLamps()));
  const lamps = await h.block(LAMPS, TUESDAY, '09:00-10:00');
  const later = await h.block(LAMPS, '2026-03-04', '09:00-10:00');
  const mill = await h.block({ id: 'tt0000006' }, TUESDAY, '10:00-11:00');
  const page = await browse(t, h.url);
  const says = (block: { id: string }, words: string) =>
    until(() => page.run(`document.querySelector('#block-${block.id} .state')?.textContent === ${JSON.stringify(words)}`)).catch(async () =>
      assert.equal(await page.run(`document.querySelector('#block-${block.id}').textContent`), words),
    );
  await page.shows('Makes sure every episode can play.');
  await page.click('Lock In');
  await page.shows('Looking for The Lamp Makers, season 1, episode 2…');
  await says(lamps, '1 of 2 ready, looking');
  await says(later, 'Waiting');
  await says(mill, 'Waiting');
  const count = () => page.run(`document.querySelector('#lock-in-count').textContent`);
  assert.match(await count(), /^\d+ of \d+ ready, 1 tried\./);
  openLamps();
  await page.shows('Looking for The Old Mill, season 2, episode 1…');
  await says(mill, 'Looking: season 2');
  // The five episodes of the lamps, and the one that had nothing: that counts too.
  assert.match(await count(), / 6 tried\./);
  openMill();
  await page.shows('Everything here is ready to play.');
  assert.deepEqual(page.errors, []);
});

test('the page says that the Hub needs an update for the Survey, and when a check is a full one', { skip }, async (t) => {
  const h = await home(t, { checkPauseMs: 0, retryMs: 20 });
  await h.connect();
  h.hub.survey = 'missing';
  await h.block(LAMPS, TUESDAY, '09:00-09:20');
  const open = h.hub.hold('tt0000001:1:1');
  t.after(open);
  const page = await browse(t, h.url);
  await page.shows('Makes sure every episode can play.');
  await page.click('Lock In');
  await page.shows('Codename: Kaiju needs an update before episodes can be checked.');
  h.hub.survey = 'off';
  await page.shows('Full check: Survey is off in the Hub. Looking for The Lamp Makers, season 1, episode 1…');
  open();
  await page.shows('Everything here is ready to play.');
  assert.deepEqual(page.errors, []);
});

test('Lock In on the page tells how far it is, and marks what is there and what is not', { skip }, async (t) => {
  const h = await home(t, { checkPauseMs: 600_000, retryMs: 20 });
  await h.connect();
  for (const episode of [1, 2, 3, 4]) h.hub.episode(`tt0000002:1:${episode}`, 'empty');
  await h.block(LAMPS, TUESDAY, '09:00-10:00');
  await h.block(FERRY, TUESDAY, '22:00-01:00');
  const page = await browse(t, h.url);
  await page.shows('Until 1:00 AM: Ferry Lane');
  await page.shows('Makes sure every episode can play.');
  await page.click('Lock In');
  // An hour has 3 episodes and three hours have 8.
  await page.shows('of 11 ready');
  assert.equal((await h.post('/api/lock-in/pace', { pauseSeconds: 0 })).status, 200);
  await until(async () => (await count(page, '.block.nothing .lock.bad')) === 1, 20);
  await until(async () => (await count(page, '.block.locked .lock.good')) === 1);
  await page.shows('1 block has nothing that plays.');
  await press(page, '.block.nothing button');
  await page.shows('Nothing to play');
  await press(page, '#panel .close');
  await page.click('Day');
  await press(page, '#after');
  await page.shows('Season 1, episode 1: The Lamp Makers 1x1');
  assert.deepEqual(page.errors, []);
});

test('from the page alone: the link, a show, and then the TV plays it', { skip }, async (t) => {
  const h = await home(t);
  const page = await browse(t, h.url);
  await page.shows('Nothing can play yet: the install link of Codename: Kaiju is missing.');
  await page.open(`${h.url}/settings.html`);
  await page.shows('No install link yet.');
  await page.fill('link', 'hello');
  await page.click('Use this link');
  await page.shows('That is not an install link.');
  await page.fill('link', h.hub.link);
  await page.click('Use this link');
  // The stand-in is on this very computer, where the TV could not reach it.
  await page.shows(`${h.hub.host} works only on the server itself.`);
  assert.ok(!(await page.run('document.documentElement.outerHTML')).includes(KEY));

  await page.open(h.url);
  await press(page, '[data-date="2026-03-02"] [title="Put a show here, at 9:00 AM"]');
  await type(page, 'lamp');
  await poster(page, LAMPS);
  await becomes(h, ['2026-03-02 09:00-09:30 The Lamp Makers']);
  await h.restartServer();
  await page.open(h.url);
  await until(async () => (await count(page, '.block')) === 1);
  assert.ok(!(await page.text()).includes('Nothing can play yet'));
  h.at('2026-03-02 09:00');
  assert.equal(number(await h.play(null, true)), '1x1');
  assert.deepEqual(page.errors, []);
});

test('the bar follows the TV by itself, and its three buttons reach it', { skip }, async (t) => {
  const MONDAY = '2026-03-02';
  const h = await home(t, { heartbeatMs: 100 });
  await h.connect();
  await h.safetyNet(HARBOR, GARDEN);
  await h.block(LAMPS, MONDAY, '09:00-12:00');
  h.at(`${MONDAY} 09:10`);
  const page = await browse(t, h.url);
  await page.shows('The TV has not said anything yet.');

  const tv = new StandInTv(h);
  t.after(() => tv.turnOff());
  tv.turnOn();
  await page.shows('The Lamp Makers, season 1, episode 1: The Lamp Makers 1x1');
  await tv.reaches(12 * MINUTE);
  await page.shows('12 of 30 minutes.');
  await page.click('Skip this episode');
  await page.shows('The Lamp Makers, season 1, episode 2');

  await page.click('Turn subtitles off');
  await until(() => !tv.subtitlesOn);
  await page.click('Turn subtitles on');
  await until(() => tv.subtitlesOn);

  await page.click('Go to what is on now');
  await page.shows('The TV has the right show already.');
  await h.block(FERRY, MONDAY, '12:00-13:00');
  // The TV plays past the end of the block, and somebody wants the next show at once.
  h.at(`${MONDAY} 12:01`);
  // For the server the TV was away in the hours that the clock jumped over.
  await until(async () => (await h.now()).tv.since?.time === '12:01');
  await page.click('Go to what is on now');
  await until(() => tv.playing?.show === 'Ferry Lane');
  await page.shows('Ferry Lane, season 1, episode 1');

  await tv.over('the picture stood still');
  await page.click('1 problem');
  await page.shows('12:01 PM: Ferry Lane, season 1, episode 1. The picture stood still.');
  await key(page, 'Escape', 'Escape', 27);
  assert.ok(!(await page.text()).includes('The picture stood still.'));

  await tv.turnOff();
  h.at('2026-03-03 07:00');
  await page.shows('The TV has been off since Monday, March 2, 12:01 PM.');
  assert.ok(!(await page.text()).includes('Skip this episode'));
  await h.stopServer();
  await page.shows('GramTV’s server did not answer.');
  assert.deepEqual(page.errors, []);
});

test('the cards are saved as they are typed, and the TV gets them', { skip }, async (t) => {
  const h = await home(t);
  await h.connect();
  const page = await browse(t, `${h.url}/settings.html`);
  await page.fill('morning', 'Good morning, Wilhelmina!');
  await page.shows('Saved: greeting in the morning.');
  await page.fill('signature', '<i>The lamp shop</i>');
  await until(async () => (await h.next()).settings.card.signature !== '');
  await page.fill('breakMinutes', '0');
  await page.shows('Saved: break between two episodes, 0 to 5 minutes.');
  assert.equal((await h.next()).settings.upNextMs, 0);
  assert.deepEqual((await h.next()).settings.card, { greeting: 'Good morning, Wilhelmina!', signature: '<i>The lamp shop</i>' });
  await page.click('Undo');
  await until(async () => (await h.next()).settings.upNextMs === 3 * MINUTE);
  await until(() => page.run(`document.querySelector('[name=breakMinutes]').value === '3'`));

  await page.open(`${h.url}/settings.html`);
  await until(() => page.run(`document.querySelector('[name=signature]')?.value === '<i>The lamp shop</i>'`));
  assert.deepEqual(page.errors, []);
});

test('the show page shows info, sets where to start, skips seasons by clicking red pills, checks without blocking start, picks for a slot, and removes from Your shows', { skip }, async (t) => {
  const h = await home(t, { checkPauseMs: 0 });
  await h.connect();
  h.hub.episode(`${LAMPS.id}:2:2`, 'empty');
  const block = await h.block(LAMPS, TUESDAY, '09:00-10:00');
  const page = await browse(t, h.url);

  // Open the block's panel, then open the show page.
  await press(page, `#block-${block.id}`);
  await page.click('Seasons, episodes & pick…', '#panel');
  await page.shows('The story of The Lamp Makers.');
  await page.shows('About The Lamp Makers 1x1.');
  await page.shows('Slot: Tuesday, 9:00 to 10:00 AM');

  // Switch to Season 2, check Episode 2 (returns Nothing found), and verify Start here still works and skips Season 1!
  await page.click('Season 2', '#show');
  await page.shows('The Lamp Makers 2x2');
  await press(page, '#show .episode-row:nth-child(2) .link');
  await page.shows('✕ Nothing found');
  await press(page, '#show .episode-row:nth-child(2) .second-button');
  await page.shows('Next up for The Lamp Makers: Season 2, episode 2 (season 1 skipped).');
  await until(async () => (await h.get(`/api/show?id=${LAMPS.id}`)).body.skipped.includes(1));

  // Toggle Skip seasons mode and click Season 1 to turn it back on, then back to red (skipped).
  await page.click('Skip seasons…', '#show');
  await page.click('Season 1', '#show');
  await page.shows('Season 1 of The Lamp Makers is back on.');
  await page.click('Season 1', '#show');
  await page.shows('Season 1 of The Lamp Makers is skipped.');
  await page.click('Done skipping seasons', '#show');

  // Pick a specific episode (Season 1, Episode 3) for Tuesday's slot.
  await page.click('Season 1', '#show');
  await press(page, '#show .episode-row:nth-child(3) .main-button');
  await page.shows('Picked for Tuesday, 9:00 to 10:00 AM: Season 1, episode 3.');
  await page.shows('Picked to play first: Season 1, Episode 3');
  assert.deepEqual((await h.get(`/api/blocks?from=${TUESDAY}`)).body.blocks[0].pick, { season: 1, episode: 3, used: false });

  // Closing the show page with Escape returns to the panel, showing the picked episode with Clear.
  await key(page, 'Escape', 'Escape', 27);
  assert.equal(await page.run(`document.querySelector('#show').hidden`), true);
  await page.shows('Picked: S1 E3 — The Lamp Makers 1x3');
  await page.click('Clear', '#panel');
  await page.shows('Tuesday, 9:00 to 10:00 AM is back to normal order.');
  assert.equal((await h.get(`/api/blocks?from=${TUESDAY}`)).body.blocks[0].pick, undefined);

  // Close panel and remove The Lamp Makers from "Your shows" on the right, then Undo.
  await key(page, 'Escape', 'Escape', 27);
  await press(page, '#shelf .shelf-remove');
  await page.shows('Removed The Lamp Makers from Your shows (1 block taken off).');
  await until(async () => (await h.get('/api/blocks')).body.shows.length === 0);
  await page.click('Undo');
  await until(async () => (await h.get('/api/blocks')).body.shows.length === 1);
  assert.deepEqual(page.errors, []);
});
