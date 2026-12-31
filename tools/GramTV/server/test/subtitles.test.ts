import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import type { Settings } from '../src/store.ts';
import { film } from './harness/hub.ts';
import { home, LAMPS } from './harness/index.ts';
import type { Home, Json } from './harness/index.ts';
import { srt } from './harness/subtitles.ts';

const EPISODE = 'tt0000001:1:1';

/** The Lamp Makers are on, and their first episode plays from the copy that is given. */
async function onAir(t: TestContext, settings: Partial<Settings> = {}): Promise<Home> {
  const h = await home(t, settings);
  await h.connect();
  await h.block(LAMPS, '2026-03-02', '09:00-12:00');
  h.at('2026-03-02 09:10');
  return h;
}

/** What the TV gets at the address of a Play's subtitle. */
async function text(h: Home, play: Json): Promise<string> {
  assert.ok(play.subtitle, 'the Play has a subtitle');
  const answer = await fetch(new URL(play.subtitle.url, h.url));
  assert.equal(answer.status, 200);
  assert.equal(answer.headers.get('content-type'), 'application/x-subrip; charset=utf-8');
  return answer.text();
}

/** All zeros but the first and the last 8 bytes, so that its hash is easy to work out: its size + 1 + 2. */
function plainFile(): Buffer {
  const file = Buffer.alloc(200_000);
  file[0] = 1;
  file[199_992] = 2;
  return file;
}
const PLAIN_HASH = '0000000000030d43';

test('a subtitle made for the exact file goes to the TV with its Play', async (t) => {
  const h = await onAir(t);
  h.hub.copy(EPISODE, { file: plainFile() });
  h.subtitles.episode(
    EPISODE,
    { name: 'The.Lamp.Makers.S01E01.HDTV-ELM', text: srt({ late: 7 }) },
    { name: 'The.Lamp.Makers.S01E01', text: srt(), hash: PLAIN_HASH },
  );
  const play = await h.play();
  assert.deepEqual(play.subtitle, { url: `/api/tv/subtitle/${play.playId}`, hearingImpaired: false });
  assert.match(await text(h, play), /^1\n00:00:02,000 --> 00:00:05,000\nThe the lamp to the harbour, number 1000\.\n\n2\n/);
  assert.equal(h.subtitles.asked[0], `/subtitles/series/${EPISODE}/videoHash=${PLAIN_HASH}&videoSize=200000.json`);
  assert.equal((await fetch(`${h.url}/api/tv/subtitle/another`)).status, 404);
});
