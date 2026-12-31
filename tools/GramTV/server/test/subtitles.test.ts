import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';

import type { Settings } from '../src/store.ts';
import { film } from './harness/hub.ts';
import { home, LAMPS } from './harness/index.ts';
import type { Home, Json } from './harness/index.ts';
import { srt } from './harness/subtitles.ts';
import type { MadeUpSubtitle, Spoken } from './harness/subtitles.ts';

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

/** The subtitles are all made for the exact file, so that only their text decides. */
async function withExact(t: TestContext, ...texts: string[]): Promise<{ h: Home; play: Json }> {
  const h = await onAir(t);
  h.hub.copy(EPISODE, { file: plainFile() });
  h.subtitles.episode(EPISODE, ...texts.map((text) => ({ name: 'The.Lamp.Makers.S01E01', text, hash: PLAIN_HASH })));
  return { h, play: await h.play() };
}

test('among equals the one for the hearing impaired wins, as its text shows', async (t) => {
  const { h, play } = await withExact(t, srt(), srt({ hearingImpaired: true }), srt());
  assert.equal(play.subtitle.hearingImpaired, true);
  assert.match(await text(h, play), /\n\[thunder\]\n/);
});

test('speakers’ names count for the hearing impaired too, and a line that begins like one does not', async (t) => {
  const named = await withExact(t, srt().replaceAll('The we said', 'MRS. OAK: We said'));
  assert.equal(named.play.subtitle.hearingImpaired, true);
  const plain = await withExact(t, srt().replaceAll('The we said', 'Listen: we said'));
  assert.equal(plain.play.subtitle.hearingImpaired, false);
});

test('advertising and formatting are taken out, and speech stays', async (t) => {
  const block = (at: string, words: string) => `1\n${at}\n${words}\n`;
  const { h, play } = await withExact(
    t,
    srt({
      first: [
        block('00:00:00,100 --> 00:00:00,500', 'Subtitles by <b>somebody</b>'),
        block('00:00:00,600 --> 00:00:00,900', 'Advertise your product or brand here\ncontact www.subtitles.example today'),
        block('00:00:01,000 --> 00:00:01,900', '{\\an8}<font color="#ff0000">- He was moved <i>by</i> it.</font>\n- R&B < jazz.'),
      ].join('\n'),
      last: block('00:20:10,000 --> 00:20:12,000', '== sync, corrected by <font color="#00ff00">someone</font> =='),
    }),
  );
  const got = await text(h, play);
  assert.ok(got.startsWith('1\n00:00:01,000 --> 00:00:01,900\n- He was moved by it.\n- R&B jazz.\n\n2\n00:00:02,000'), got.slice(0, 200));
  assert.equal(got.match(/-->/g)!.length, 301);
  assert.doesNotMatch(got, /somebody|someone|Advertise|example|[<{]/);
});

test('what is no subtitle of a whole episode is not used', async (t) => {
  const mixed = srt().split('\n\n').reverse().join('\n\n');
  const wrong = {
    'a page': '<html><body>Too many requests</body></html>',
    'a handful of lines': srt({ lines: 12 }),
    'times that do not rise': mixed,
    'another language': srt().replace(/The .*,/g, 'Het schip is weer te laat,'),
    'far too much': srt() + ' '.repeat(2 * 1024 * 1024),
    'nothing': '',
  };
  for (const [what, wrongText] of Object.entries(wrong)) {
    assert.equal((await withExact(t, wrongText)).play.subtitle, null, what);
    assert.ok((await withExact(t, wrongText, srt())).play.subtitle, `a good one beside ${what}`);
  }
});

const at = (release: string) => `The.Lamp.Makers.S01E01.${release}`;
const OAK = at('1080p.HULU.WEB-DL.DD5.1.H.264-OAK');

/** Its first episode is a file of 200 KB and 20 minutes and a bit, and the list has these releases. */
async function withList(t: TestContext, releases: { name: string; size?: string }[], file = film({ minutes: 20.5 })): Promise<Home> {
  const h = await onAir(t);
  h.hub.copy(EPISODE, { file, releases });
  return h;
}

test('one for the same release fits: by the list, when nothing else on it can be the file', async (t) => {
  const h = await withList(t, [
    { name: `${OAK}-xpost`, size: '210 KB' },
    { name: at('1080p.BluRay.x264-FIR'), size: '900 KB' },
    { name: OAK.replace('1080p', '720p'), size: '205.5 KB' },
  ]);
  h.subtitles.episode(
    EPISODE,
    { name: at('1080p.BluRay.x264-FIR'), text: srt({ late: 9, hearingImpaired: true }) },
    { name: `${at('WEBRip.x264-OAK')}.HI`, text: srt({ late: 0.5 }) },
  );
  assert.match(await text(h, await h.play()), /^1\n00:00:02,500 /);
});

test('one for the same release fits: by the title inside the file', async (t) => {
  const h = await withList(t, [{ name: OAK, size: '210 KB' }, { name: at('BluRay.x264-FIR'), size: '210 KB' }], film({ minutes: 20.5, title: at('BluRay.x264-FIR') }));
  h.subtitles.episode(EPISODE, { name: OAK, text: srt({ late: 9 }) }, { name: at('720p.BDRip-FIR'), text: srt() });
  assert.match(await text(h, await h.play()), /^1\n00:00:02,000 /);
});

test('nothing goes to the TV when nothing shows that it fits', async (t) => {
  const either = [{ name: OAK, size: '210 KB' }, { name: at('BluRay.x264-FIR'), size: '215 KB' }];
  const unsaid = [{ name: OAK, size: '210 KB' }, { name: at('BluRay.x264-FIR'), size: '4 GB (season pack)' }];
  const oak = [{ name: OAK, size: '210 KB' }];
  const cases: [string, { name: string; size?: string }[], string][] = [
    ['two releases can be the file', either, OAK],
    ['the size of one is not known', unsaid, OAK],
    ['there is no list', [], OAK],
    ['another group', oak, at('WEB-DL-ELM')],
    ['another kind of the same group', oak, at('BluRay.x264-OAK')],
    ['the same group from another service', oak, at('AMZN.WEB-DL-OAK')],
    ['no release is said', oak, 'The Lamp Makers 1x01'],
    ['another episode by its name', oak, OAK.replace('E01', 'E02')],
  ];
  for (const [what, releases, name] of cases) {
    const h = await withList(t, releases);
    h.subtitles.episode(EPISODE, { name, text: srt() });
    assert.equal((await h.play()).subtitle, null, what);
  }
});

const MANY = { file: film({ minutes: 20.5 }), releases: [OAK, at('1080p.WEB-DL.H.264-ELM')].map((name) => ({ name, size: '210 KB' })) };

/** What goes to the TV for a copy that is one of two WEB releases, when these subtitles are there. */
async function offered(t: TestContext, ...subtitles: MadeUpSubtitle[]): Promise<{ h: Home; play: Json }> {
  const h = await onAir(t);
  h.hub.copy(EPISODE, MANY);
  h.subtitles.episode(EPISODE, ...subtitles);
  return { h, play: await h.play() };
}

test('one that names the right release but holds another episode, or another cut, is not used', async (t) => {
  const others = [
    { name: at('HDTV.x264-FIR'), text: srt({ late: 3 }) },
    { name: at('DVDRip.XviD-ASH'), text: srt({ late: 6 }) },
  ];
  const cases = {
    'another episode': srt({ episode: 2 }),
    'lines after the end of the video': srt({ lines: 320 }),
    'made for a slower copy': srt({ stretch: 1.04 }),
    'only the first half': srt({ lines: 150 }),
  };
  for (const [what, wrong] of Object.entries(cases)) {
    const h = await withList(t, [{ name: OAK, size: '210 KB' }]);
    h.subtitles.episode(EPISODE, { name: OAK, text: wrong }, ...others);
    assert.equal((await h.play()).subtitle, null, what);
  }
  const h = await withList(t, [{ name: OAK, size: '210 KB' }]);
  h.subtitles.episode(EPISODE, { name: OAK, text: srt() }, ...others);
  assert.match(await text(h, await h.play()), /^1\n00:00:02,000 /);
});

test('of several for the exact file, those that agree win, and two that do not agree are both left', async (t) => {
  const exact = (text: string) => ({ name: 'The.Lamp.Makers.S01E01', text, hash: PLAIN_HASH });
  const late = srt({ late: 4, hearingImpaired: true });
  const h = await onAir(t);
  h.hub.copy(EPISODE, { file: plainFile() });
  h.subtitles.episode(EPISODE, exact(late), exact(srt({ late: 0.2 })), exact(srt()));
  assert.match(await text(h, await h.play()), /^1\n00:00:02,[02]00 /);

  const doubt = await onAir(t);
  doubt.hub.copy(EPISODE, { file: plainFile() });
  doubt.subtitles.episode(EPISODE, exact(late), exact(srt()));
  assert.equal((await doubt.play()).subtitle, null);
});

test('one fits without a word of the release when several made for the same kind of copy agree, and none does not', async (t) => {
  const web = (group: string, spoken: Spoken) => ({ name: at(`WEB-DL.H.264-${group}`), text: srt(spoken) });
  const agreed = [web('FIR', { late: 0.1 }), web('ASH', { late: 0.3, hearingImpaired: true }), web('YEW', {})];
  const bluray = { name: at('BluRay.x264-BAY'), text: srt({ late: 5 }) };
  const good = await offered(t, bluray, ...agreed);
  assert.match(await text(good.h, good.play), /^1\n00:00:02,300 /);
  assert.equal(good.play.subtitle.hearingImpaired, true);

  const cases: Record<string, MadeUpSubtitle[]> = {
    'one of them does not agree': [...agreed, web('BAY', { late: 5 })],
    'they agree, but one text under three names is one': [web('FIR', {}), web('ASH', {}), web('YEW', {})],
    'they all come from one group': [web('FIR', { late: 0.1 }), web('FIR', { late: 0.3 }), web('FIR', {})],
    'they are for another kind of copy': agreed.map(({ name, text }) => ({ name: name.replace('WEB-DL', 'BluRay'), text })),
    'they are for a longer video': [0.1, 0.3, 0].map((late, n) => web(['FIR', 'ASH', 'YEW'][n]!, { late, lines: 320 })),
    'they are for a shorter video': [0.1, 0.3, 0].map((late, n) => web(['FIR', 'ASH', 'YEW'][n]!, { late, lines: 240 })),
  };
  for (const [what, subtitles] of Object.entries(cases)) {
    assert.equal((await offered(t, ...subtitles)).play.subtitle, null, what);
  }
});
