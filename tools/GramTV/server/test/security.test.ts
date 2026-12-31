// Security regression tests: each proves a real boundary through the live server or script.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { start } from '../src/app.ts';
import { KEY } from './harness/hub.ts';
import { home, LAMPS } from './harness/index.ts';
import type { Home } from './harness/index.ts';
import { srt } from './harness/subtitles.ts';

function raw(
  h: Home,
  { method = 'GET', path = '/api/settings', headers = {}, body }: { method?: string; path?: string; headers?: Record<string, string>; body?: string },
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; text: string }> {
  const { port } = new URL(h.url);
  return new Promise((done, failed) => {
    const sent = request({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, ...headers } }, (answer) => {
      let text = '';
      answer.on('data', (part) => (text += part));
      answer.on('end', () => done({ status: answer.statusCode!, headers: answer.headers, text }));
    });
    sent.on('error', failed);
    sent.end(body);
  });
}

test('TV error messages never leak the Hub install-link key to the page or state problems', async (t) => {
  const h = await home(t);
  await h.connect();
  await h.block(LAMPS, '2026-03-02', '09:00-12:00');
  h.at('2026-03-02 09:05');

  const play = await h.play();
  await h.event(play.playId, 'failed', { reason: `HTTP 502 loading ${play.url}` });
  await h.beat(play.playId, { error: `Source failed at ${h.hub.link}` });

  const now = await h.now();
  assert.ok(!JSON.stringify(now).includes(KEY), `key leaked in /api/now: ${JSON.stringify(now.problems)}`);
  const saved = JSON.parse(readFileSync(join(h.folder, 'state.json'), 'utf8'));
  assert.ok(!JSON.stringify(saved.playback.problems).includes(KEY), 'key leaked in saved problems');
  assert.ok(!JSON.stringify(saved.playback.plays.map((p: { reason: string | null }) => p.reason)).includes(KEY), 'key leaked in play.reason');
});

test('state folder, existing state.json, and pre-existing .new file are locked to owner-only permissions', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'gramtv-perm-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  chmodSync(folder, 0o755);
  const statePath = join(folder, 'state.json');
  const newPath = `${statePath}.new`;
  writeFileSync(statePath, JSON.stringify({ hub: { link: null } }), { mode: 0o644 });
  chmodSync(statePath, 0o644);
  writeFileSync(newPath, 'leftover', { mode: 0o644 });
  chmodSync(newPath, 0o644);

  const app = await start({
    folder,
    port: 0,
    host: '127.0.0.1',
    titlesUrl: 'http://127.0.0.1:1',
    subtitlesUrl: 'http://127.0.0.1:1',
    clock: { now: () => Date.now() },
  });
  t.after(() => app.stop());

  assert.equal(statSync(folder).mode & 0o777, 0o700);
  assert.equal(statSync(statePath).mode & 0o777, 0o600);

  const res = await fetch(`${app.url}/api/cards`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ morning: 'Hi', afternoon: 'Hi', evening: 'Hi', signature: '', breakMinutes: 1, welcomeMinutes: 1 }),
  });
  assert.equal(res.status, 200);
  assert.equal(statSync(statePath).mode & 0o777, 0o600);
  assert.equal(existsSync(newPath), false);
});

test('non-object state.json fails cleanly as damaged', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'gramtv-badstate-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  writeFileSync(join(folder, 'state.json'), 'null');
  await assert.rejects(
    start({
      folder,
      port: 0,
      host: '127.0.0.1',
      titlesUrl: 'http://127.0.0.1:1',
      subtitlesUrl: 'http://127.0.0.1:1',
      clock: { now: () => Date.now() },
    }),
    /is damaged/,
  );
});

test('cross-site browser GET requests to /api/* are refused, headers isolate origin, and WebSocket upgrades close', async (t) => {
  const h = await home(t);
  for (const path of ['/api/settings', '/api/now', '/api/blocks', '/api/shows?search=lamp']) {
    assert.equal((await raw(h, { path, headers: { 'sec-fetch-site': 'cross-site' } })).status, 403, `cross-site ${path}`);
    assert.equal((await raw(h, { path, headers: { 'sec-fetch-site': 'same-site' } })).status, 403, `same-site ${path}`);
    assert.equal((await raw(h, { path, headers: { origin: 'https://evil.example' } })).status, 403, `origin ${path}`);
    assert.equal((await raw(h, { path, headers: { 'sec-fetch-site': 'same-origin' } })).status, 200, `same-origin ${path}`);
    assert.equal((await raw(h, { path })).status, 200, `direct ${path}`);
  }

  for (const path of ['/', '/api/settings']) {
    const res = await raw(h, { path });
    assert.equal(res.status, 200);
    assert.equal(res.headers['cross-origin-resource-policy'], 'same-origin');
    assert.equal(res.headers['cross-origin-opener-policy'], 'same-origin');
    assert.equal(res.headers['x-frame-options'], 'DENY');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.equal(res.headers['referrer-policy'], 'no-referrer');
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.match(String(res.headers['content-security-policy']), /frame-ancestors 'none'/);
  }

  // WebSocket upgrade is not accepted.
  const { port } = new URL(h.url);
  await assert.rejects(
    new Promise<void>((resolve, reject) => {
      const req = request({
        host: '127.0.0.1',
        port,
        path: '/api/settings',
        headers: {
          host: `127.0.0.1:${port}`,
          connection: 'Upgrade',
          upgrade: 'websocket',
          'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==',
          'sec-websocket-version': '13',
        },
      });
      req.on('upgrade', () => resolve());
      req.on('response', (res) => reject(new Error(`status ${res.statusCode}`)));
      req.on('error', reject);
      req.end();
    }),
  );
});

test('control characters, ANSI escapes, and BiDi overrides are stripped from external text', async (t) => {
  const h = await home(t);
  await h.connect();
  const dirty = '\x1b[31mEvil\x1b[0m\u202e\x07\r\nShow';
  h.titles.show({ id: 'tt0009999', name: dirty, year: '1990', seasons: [1] });

  const search = await h.get('/api/shows?search=evil');
  assert.equal(search.status, 200);
  const foundName: string = search.body.shows[0].name;
  assert.doesNotMatch(foundName, /[\x00-\x1f\x7f-\x9f\u202e]/);

  await h.block({ id: 'tt0009999' }, '2026-03-02', '09:00-10:00');
  h.at('2026-03-02 09:05');
  const play = await h.play();
  await h.event(play.playId, 'failed', { reason: 'Bad\x1b[2J\u202e\nforged line' });
  const now = await h.now();
  assert.doesNotMatch(JSON.stringify(now.problems), /[\x00-\x1f\x7f-\x9f\u202e]/);

  const cards = await h.post('/api/cards', {
    morning: 'Hi\x1b[31m\u202e!',
    afternoon: 'Good',
    evening: 'Good',
    signature: 'Sig\x07',
    breakMinutes: 1,
    welcomeMinutes: 1,
  });
  assert.equal(cards.status, 200);
  assert.doesNotMatch(JSON.stringify(cards.body.cards), /[\x00-\x1f\x7f-\x9f\u202e]/);
});

test('title site redirects are refused and never reach internal servers', async (t) => {
  let trapHits = 0;
  const trap = createServer((_req, res) => {
    trapHits++;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ metas: [{ id: 'tt0000001', name: 'Leaked' }] }));
  });
  await new Promise<void>((done) => trap.listen(0, '127.0.0.1', done));
  t.after(() => new Promise<void>((done) => trap.close(() => done())));
  const trapPort = (trap.address() as AddressInfo).port;

  const redirector = createServer((_req, res) => {
    res.writeHead(302, { location: `http://127.0.0.1:${trapPort}/secret` });
    res.end();
  });
  await new Promise<void>((done) => redirector.listen(0, '127.0.0.1', done));
  t.after(() => new Promise<void>((done) => redirector.close(() => done())));
  const redirPort = (redirector.address() as AddressInfo).port;

  const folder = mkdtempSync(join(tmpdir(), 'gramtv-redir-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const app = await start({
    folder,
    port: 0,
    host: '127.0.0.1',
    titlesUrl: `http://127.0.0.1:${redirPort}`,
    subtitlesUrl: 'http://127.0.0.1:1',
    clock: { now: () => Date.now() },
  });
  t.after(() => app.stop());

  const res = await fetch(`${app.url}/api/shows?search=lamp`);
  assert.equal(res.status, 502);
  assert.equal(trapHits, 0);
});

test('title site follows up to 3 https sibling redirects, and refuses other sites, http downgrades, and private IPs', async (t) => {
  const v4 = (...octets: number[]) => octets.join('.');
  const showBody = Buffer.from(
    JSON.stringify({
      meta: {
        id: 'tt0000010',
        name: 'Harbor Lanterns',
        releaseInfo: '1984',
        runtime: '30 min',
        videos: [{ season: 1, episode: 1, name: 'Pilot', released: '1984-01-01T00:00:00.000Z' }],
      },
    }),
  );

  let mode: 'sibling' | 'three-hops' | 'four-hops' | 'other-site' | 'http-downgrade' | 'bad-port' | 'private-ip' | 'mixed-ip' = 'sibling';
  const contacted: string[] = [];
  const folder = mkdtempSync(join(tmpdir(), 'gramtv-sibling-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));

  const app = await start({
    folder,
    port: 0,
    host: '127.0.0.1',
    titlesUrl: 'https://v3.cinemeta.example',
    subtitlesUrl: 'http://127.0.0.1:1',
    clock: { now: () => new Date('2026-03-02T09:00').getTime() },
    site: {
      resolve(host, _opts, cb) {
        if (host === 'private.cinemeta.example') return cb(null, [{ address: v4(192, 168, 0, 1), family: 4 }]);
        if (host === 'mixed.cinemeta.example') {
          return cb(null, [
            { address: '93.184.216.34', family: 4 },
            { address: '127.0.0.1', family: 4 },
          ]);
        }
        cb(null, [{ address: '93.184.216.34', family: 4 }]);
      },
      async send(url) {
        contacted.push(url.href);
        if (url.hostname === 'v3.cinemeta.example') {
          const targets: Record<typeof mode, string> = {
            sibling: 'https://live.cinemeta.example/meta/series/tt0000010.json',
            'three-hops': 'https://hop1.cinemeta.example/meta/series/tt0000010.json',
            'four-hops': 'https://hop0.cinemeta.example/meta/series/tt0000010.json',
            'other-site': 'https://evil.example/meta/series/tt0000010.json',
            'http-downgrade': 'http://live.cinemeta.example/meta/series/tt0000010.json',
            'bad-port': 'https://live.cinemeta.example:8443/meta/series/tt0000010.json',
            'private-ip': 'https://private.cinemeta.example/meta/series/tt0000010.json',
            'mixed-ip': 'https://mixed.cinemeta.example/meta/series/tt0000010.json',
          };
          return { status: 307, location: targets[mode] };
        }
        if (url.hostname === 'hop0.cinemeta.example') return { status: 307, location: 'https://hop1.cinemeta.example/meta/series/tt0000010.json' };
        if (url.hostname === 'hop1.cinemeta.example') return { status: 307, location: 'https://hop2.cinemeta.example/meta/series/tt0000010.json' };
        if (url.hostname === 'hop2.cinemeta.example') return { status: 307, location: 'https://live.cinemeta.example/meta/series/tt0000010.json' };
        if (url.hostname === 'live.cinemeta.example') return { status: 200, body: showBody };
        return { status: 200, body: showBody };
      },
    },
  });
  t.after(() => app.stop());

  // 1) One https sibling redirect works and returns episodes.
  mode = 'sibling';
  contacted.length = 0;
  const ok1 = await fetch(`${app.url}/api/show?id=tt0000010`);
  assert.equal(ok1.status, 200);
  const body1 = await ok1.json();
  assert.equal(body1.name, 'Harbor Lanterns');
  assert.equal(body1.episodes.length, 1);
  assert.deepEqual(contacted, [
    'https://v3.cinemeta.example/meta/series/tt0000010.json',
    'https://live.cinemeta.example/meta/series/tt0000010.json',
  ]);

  // 2) Three hops (the maximum) still work.
  mode = 'three-hops';
  contacted.length = 0;
  const ok3 = await fetch(`${app.url}/api/show?id=tt0000011`);
  assert.equal(ok3.status, 200);
  assert.equal(contacted.length, 4);

  // 3) Four hops are refused without contacting the 4th redirect target.
  mode = 'four-hops';
  contacted.length = 0;
  const tooMany = await fetch(`${app.url}/api/show?id=tt0000012`);
  assert.equal(tooMany.status, 502);
  assert.equal(contacted.some((u) => u.includes('live.cinemeta.example')), false);

  // 4) Other site, http downgrade, non-default port, and private/mixed IPs are refused and never contacted.
  for (const [idx, badMode] of (['other-site', 'http-downgrade', 'bad-port', 'private-ip', 'mixed-ip'] as const).entries()) {
    mode = badMode;
    contacted.length = 0;
    const res = await fetch(`${app.url}/api/show?id=tt000002${idx}`);
    assert.equal(res.status, 502, `${badMode} must be refused`);
    assert.deepEqual(contacted, [`https://v3.cinemeta.example/meta/series/tt000002${idx}.json`], `${badMode} target must never be contacted`);
  }
});

test('Hub rejects root manifest links, encoded traversal or non-/play/v paths, and error bodies that hang', async (t) => {
  const h = await home(t);
  // Root /manifest.json (empty base path) must be rejected so own() cannot match the whole host.
  const rootServer = createServer((req, res) => {
    if (req.url === '/manifest.json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'com.codenamekaiju.addon' }));
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((done) => rootServer.listen(0, '127.0.0.1', done));
  t.after(() => new Promise<void>((done) => rootServer.close(() => done())));
  const rootPort = (rootServer.address() as AddressInfo).port;

  const rootRes = await h.post('/api/hub-link', { link: `http://127.0.0.1:${rootPort}/manifest.json` });
  assert.equal(rootRes.status, 400);

  // Hub returning 503 with an endless/stalled body must fail fast without waiting for CHECK_MS.
  const hanging = createServer((_req, res) => {
    res.writeHead(503, { 'content-type': 'text/plain' });
    res.write('still here...');
    // Intentionally never end.
  });
  await new Promise<void>((done) => hanging.listen(0, '127.0.0.1', done));
  t.after(() => {
    hanging.closeAllConnections();
    return new Promise<void>((done) => hanging.close(() => done()));
  });
  const hangPort = (hanging.address() as AddressInfo).port;
  const started = Date.now();
  const hangRes = await h.post('/api/hub-link', { link: `http://127.0.0.1:${hangPort}/stremio/k3y/manifest.json` });
  assert.equal(hangRes.status, 400);
  assert.ok(Date.now() - started < 3000, '503 with endless body should return promptly');

  // Encoded traversal and extra segments before /play/v must be refused by Hub hunt.
  let evilTarget = `/stremio/${KEY}/%2e%2e/%2e%2e/admin/play/v?path=x`;
  const evilHub = createServer((req, res) => {
    const url = req.url ?? '/';
    if (url === `/stremio/${KEY}/manifest.json`) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return void res.end(JSON.stringify({ id: 'com.codenamekaiju.addon' }));
    }
    if (url.startsWith(`/stremio/${KEY}/stream/series/`)) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return void res.end(JSON.stringify({ streams: [{ url: `http://hub.example/stremio/${KEY}/play/stream/entry` }] }));
    }
    if (url === `/stremio/${KEY}/play/stream/entry`) {
      res.writeHead(302, { location: `http://hub.example${evilTarget}` });
      return void res.end();
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((done) => evilHub.listen(0, '127.0.0.1', done));
  t.after(() => {
    evilHub.closeAllConnections();
    return new Promise<void>((done) => evilHub.close(() => done()));
  });
  const evilPort = (evilHub.address() as AddressInfo).port;

  assert.equal((await h.post('/api/hub-link', { link: `http://127.0.0.1:${evilPort}/stremio/${KEY}/manifest.json` })).status, 200);
  await h.block(LAMPS, '2026-03-02', '09:00-12:00');
  h.at('2026-03-02 09:05');

  const settled1 = await h.settled();
  assert.equal(settled1.state, 'waiting', 'encoded traversal /%2e%2e/ must not become a ready play');

  // Also test extra segment `<base>/other/play/v`.
  evilTarget = `/stremio/${KEY}/other/play/v?path=x`;
  h.later(15);
  const settled2 = await h.settled();
  assert.equal(settled2.state, 'waiting', '<base>/other/play/v must not become a ready play');
});

test('subtitle add-on cannot reach localhost subdomains or private/home-network IPs', async (t) => {
  // 1) Localhost single-label add-on must not allow sibling *.localhost URLs.
  const h = await home(t);
  await h.stopServer();
  const { port: subPort } = new URL(h.subtitles.url);
  const app = await start({
    folder: h.folder,
    port: 0,
    host: '127.0.0.1',
    titlesUrl: h.titles.url,
    subtitlesUrl: `http://localhost:${subPort}`,
    clock: { now: () => new Date('2026-03-02T09:10').getTime() },
  });
  t.after(() => app.stop());

  const post = async (path: string, body: unknown) =>
    (await fetch(app.url + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();

  await post('/api/hub-link', { link: h.hub.link });
  await post('/api/blocks', { showId: LAMPS.id, date: '2026-03-02', start: '09:00', end: '12:00' });

  const file = Buffer.alloc(200_000);
  file[0] = 1;
  file[199_992] = 2;
  const hash = '0000000000030d43';
  h.hub.copy('tt0000001:1:1', { file });
  h.subtitles.episode(
    'tt0000001:1:1',
    // Sibling *.localhost URL must be rejected by #own() before any fetch!
    { name: 'The.Lamp.Makers.S01E01', text: srt(), hash, more: { url: 'http://evil.localhost/file.srt' } },
  );

  // Also test public-IP validator and shared readSiteText directly so sibling add-on hosts resolving to LAN/loopback are refused.
  const { isPublicIp, readSiteText } = await import('../src/site.ts');
  const v4 = (...octets: number[]) => octets.join('.');
  for (const blocked of [
    '127.0.0.1',
    v4(10, 0, 0, 1),
    v4(172, 16, 0, 1),
    v4(192, 168, 0, 1),
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '::1',
    '::',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    `::ffff:${v4(192, 168, 0, 1)}`,
    '::ffff:127.0.0.1',
    '::ffff:c0a8:0001',
  ]) {
    assert.equal(isPublicIp(blocked), false, `${blocked} must be blocked`);
  }
  for (const allowed of ['93.184.216.34', '1.1.1.1', '2606:2800:220:1:248:1893:25c8:1946']) {
    assert.equal(isPublicIp(allowed), true, `${allowed} must be allowed`);
  }

  let internalHits = 0;
  const internal = createServer((_req, res) => {
    internalHits++;
    res.writeHead(200).end(srt());
  });
  await new Promise<void>((done) => internal.listen(0, '127.0.0.1', done));
  t.after(() => new Promise<void>((done) => internal.close(() => done())));
  const internalPort = (internal.address() as AddressInfo).port;
  const subBase = new URL('https://opensubtitles-v3.strem.io');
  assert.equal(
    await readSiteText(subBase, `http://subs.strem.io:${internalPort}/file.srt`, 1024 * 1024, AbortSignal.timeout(2000)),
    undefined,
  );
  assert.equal(internalHits, 0);

  let resolveCalls = 0;
  const blockedText = await readSiteText(subBase, 'https://subs.strem.io/file.srt', 1024 * 1024, AbortSignal.timeout(2000), {
    resolve(_host, _opts, cb) {
      resolveCalls++;
      cb(null, [{ address: '127.0.0.1', family: 4 }]);
    },
  });
  assert.equal(blockedText, undefined);
  assert.equal(resolveCalls, 1);

  let play;
  for (let i = 0; i < 200; i++) {
    const next = await post('/api/tv/next', { after: null, inMs: 0, wake: false });
    if (next.state === 'ready') {
      play = next.play;
      break;
    }
    await new Promise((done) => setTimeout(done, 15));
  }
  assert.ok(play);
  assert.equal(play.subtitle, null);
});

test('copy-day scales cleanly without O(N^2) freeze and enforces a block cap', async (t) => {
  const h = await home(t);
  // Put 60 10-minute blocks on Tuesday 2026-03-03 (00:00..10:00).
  for (let i = 0; i < 60; i++) {
    const startM = i * 10;
    const endM = startM + 10;
    const fmt = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    await h.block(LAMPS, '2026-03-03', `${fmt(startM)}-${fmt(endM)}`);
  }
  const to = Array.from({ length: 60 }, (_, idx) => {
    const d = new Date(Date.UTC(2026, 2, 4 + idx));
    return d.toISOString().slice(0, 10);
  });

  const began = Date.now();
  const res = await h.post('/api/copy-day', { from: '2026-03-03', to });
  assert.equal(res.status, 200);
  // All but the 6 in the hour that is skipped on March 8.
  assert.equal(res.body.copied, 3594);
  assert.ok(Date.now() - began < 2000, `copy-day of 3600 blocks took ${Date.now() - began}ms`);

  // Copying another 60 days (would exceed 5,000 blocks) is cleanly refused with 400.
  const more = Array.from({ length: 60 }, (_, idx) => {
    const d = new Date(Date.UTC(2026, 4, 4 + idx));
    return d.toISOString().slice(0, 10);
  });
  const capped = await h.post('/api/copy-day', { from: '2026-03-03', to: more });
  assert.equal(capped.status, 400);
});

test('huge Content-Range size and malformed MKV header do not break file probing', async (t) => {
  const h = await home(t);
  await h.connect();
  await h.block(LAMPS, '2026-03-02', '09:00-12:00');
  h.at('2026-03-02 09:05');

  // 1) Malformed MKV with 0x00 VINT and truncated Info element at end of 64 KB still produces a valid hash.
  const badMkv = Buffer.alloc(200_000);
  badMkv[0] = 1;
  badMkv[199_992] = 2;
  // Place Matroska Info ID (1549a966) followed by 0x00 byte right near the end of first 64 KB.
  Buffer.from('1549a96600', 'hex').copy(badMkv, 65_530);
  h.hub.copy('tt0000001:1:1', { file: badMkv });
  // Compute expected hash: size + sum of 8-byte LE chunks in first & last 64KB.
  let sum = BigInt(badMkv.length);
  for (const end of [badMkv.subarray(0, 65_536), badMkv.subarray(badMkv.length - 65_536)]) {
    for (let at = 0; at < 65_536; at += 8) sum += end.readBigUInt64LE(at);
  }
  const hash = BigInt.asUintN(64, sum).toString(16).padStart(16, '0');
  h.subtitles.episode('tt0000001:1:1', { name: 'The.Lamp.Makers.S01E01', text: srt(), hash });

  const play = await h.play();
  assert.ok(play.subtitle, 'malformed MKV header must not discard valid file hash');

  // 2) Huge Content-Range total size (overflows to Infinity) must not trigger Range: bytes=Infinity-Infinity.
  const ranges: string[] = [];
  const hugeHub = createServer((req, res) => {
    const url = req.url ?? '/';
    if (url === `/stremio/${KEY}/manifest.json`) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return void res.end(JSON.stringify({ id: 'com.codenamekaiju.addon' }));
    }
    if (url.startsWith(`/stremio/${KEY}/stream/series/`)) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return void res.end(JSON.stringify({ streams: [{ url: `http://hub.example/stremio/${KEY}/play/v?path=ep` }] }));
    }
    if (url.startsWith(`/stremio/${KEY}/play/v`)) {
      ranges.push(String(req.headers.range ?? ''));
      res.writeHead(206, { 'content-range': `bytes 0-65535/${'9'.repeat(400)}` });
      return void res.end(Buffer.alloc(65_536));
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((done) => hugeHub.listen(0, '127.0.0.1', done));
  t.after(() => {
    hugeHub.closeAllConnections();
    return new Promise<void>((done) => hugeHub.close(() => done()));
  });
  const hugePort = (hugeHub.address() as AddressInfo).port;
  assert.equal((await h.post('/api/hub-link', { link: `http://127.0.0.1:${hugePort}/stremio/${KEY}/manifest.json` })).status, 200);
  await h.play(play.playId);
  assert.ok(ranges.length === 1 && !ranges.some((r) => r.includes('Infinity')), `unexpected ranges: ${JSON.stringify(ranges)}`);
});

test('oversized Content-Length is refused immediately, deep JSON returns 400, and __proto__ does not pollute', async (t) => {
  const h = await home(t);
  const { port } = new URL(h.url);

  // Oversized Content-Length refused immediately without sending body.
  const began = Date.now();
  const status413 = await new Promise<number>((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method: 'POST',
        path: '/api/tv/next',
        headers: { host: `127.0.0.1:${port}`, 'content-type': 'application/json', 'content-length': '999999999' },
      },
      (res) => resolve(res.statusCode!),
    );
    req.on('error', reject);
    req.flushHeaders();
  });
  assert.equal(status413, 413);
  assert.ok(Date.now() - began < 2000, 'oversized Content-Length should fail immediately');

  // Deeply nested JSON within the 64 KB cap never crashes the server.
  const deepObj = await raw(h, {
    method: 'POST',
    path: '/api/tv/next',
    headers: { 'content-type': 'application/json' },
    body: '{"a":'.repeat(10_000) + '1' + '}'.repeat(10_000),
  });
  assert.ok(deepObj.status === 200 || deepObj.status === 400);
  const deepArr = await raw(h, {
    method: 'POST',
    path: '/api/tv/next',
    headers: { 'content-type': 'application/json' },
    body: '['.repeat(20_000) + ']'.repeat(20_000),
  });
  assert.equal(deepArr.status, 400);
  assert.equal((await raw(h, {})).status, 200);

  // __proto__ keys do not pollute Object.prototype.
  const proto = await raw(h, {
    method: 'POST',
    path: '/api/tv/next',
    headers: { 'content-type': 'application/json' },
    body: '{"__proto__":{"gramtvPolluted":true},"constructor":{"prototype":{"gramtvPolluted":true}}}',
  });
  assert.equal(proto.status, 200);
  assert.equal(({} as Record<string, unknown>).gramtvPolluted, undefined);
});

test('gramtv.sh rejects newline unit injection and bad ports, and keeps GRAMTV_TRY state in XDG_RUNTIME_DIR', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'gramtv-sh-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'bin');
  const homeDir = join(dir, 'home');
  const runtimeDir = join(dir, 'run');
  mkdirSync(bin, { recursive: true });
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(runtimeDir, { recursive: true });

  // Stub systemctl, curl, loginctl so nothing touches the host's systemd.
  for (const [name, script] of [
    ['systemctl', '#!/usr/bin/env bash\nexit 0\n'],
    ['curl', '#!/usr/bin/env bash\nexit 0\n'],
    ['loginctl', '#!/usr/bin/env bash\necho yes\n'],
  ]) {
    writeFileSync(join(bin, name), script, { mode: 0o755 });
  }

  const scriptPath = join(import.meta.dirname, '../gramtv.sh');
  const runSh = (extraEnv: Record<string, string>) =>
    execFileSync('bash', [scriptPath, 'install'], {
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        HOME: homeDir,
        XDG_RUNTIME_DIR: runtimeDir,
        USER: 'tester',
        ...extraEnv,
      },
      encoding: 'utf8',
      stdio: 'pipe',
    });

  // Newline injection in GRAMTV_STATE must be refused and write no unit file.
  assert.throws(() => runSh({ GRAMTV_STATE: '/tmp/ok\nExecStartPre=/bin/true' }));
  assert.equal(existsSync(join(homeDir, '.config/systemd/user/gramtv.service')), false);

  // Out-of-range ports must be refused.
  assert.throws(() => runSh({ GRAMTV_PORT: '0', GRAMTV_STATE: join(dir, 'state') }));
  assert.throws(() => runSh({ GRAMTV_PORT: '70000', GRAMTV_STATE: join(dir, 'state') }));

  // Without a folder for the try it says so, and does nothing.
  assert.throws(() => runSh({ GRAMTV_TRY: '1', XDG_RUNTIME_DIR: '' }), (error: { status: number; stderr: string }) => {
    assert.deepEqual([error.status, error.stderr], [1, 'XDG_RUNTIME_DIR is not set.\n']);
    return true;
  });

  // GRAMTV_TRY=1 must place its state inside XDG_RUNTIME_DIR, never /tmp.
  runSh({ GRAMTV_TRY: '1' });
  const tryUnit = readFileSync(join(runtimeDir, 'systemd/user/gramtv-try.service'), 'utf8');
  assert.match(tryUnit, new RegExp(`Environment="GRAMTV_STATE=${runtimeDir}/gramtv-try"`));
  assert.doesNotMatch(tryUnit, /\/tmp\/gramtv-try/);
});
