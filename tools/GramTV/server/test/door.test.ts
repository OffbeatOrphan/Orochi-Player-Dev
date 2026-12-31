// Who may ask, and what a request may hold.
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { hostname } from 'node:os';
import { test } from 'node:test';

import { home } from './harness/index.ts';
import type { Home } from './harness/index.ts';

interface Raw {
  method?: string;
  path?: string;
  headers?: Record<string, string>;
  body?: string;
}

/** A request with exactly these headers, which `fetch` would not send. */
function raw(h: Home, { method = 'GET', path = '/api/settings', headers = {}, body }: Raw): Promise<{ status: number; text: string }> {
  const { port } = new URL(h.url);
  return new Promise((done, failed) => {
    const sent = request({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, ...headers } }, (answer) => {
      let text = '';
      answer.on('data', (part) => (text += part));
      answer.on('end', () => done({ status: answer.statusCode!, text }));
    });
    sent.on('error', failed);
    sent.end(body);
  });
}

test('only the name or an address of this computer is answered', async (t) => {
  const h = await home(t);
  const status = async (host: string) => (await raw(h, { headers: { host } })).status;
  for (const host of ['localhost', 'gramtv.local', 'gramtv.local:1941', 'GRAMTV.LOCAL:1941', '127.0.0.1:1941', '192.0.2.1:1941', '[::1]:1941', hostname(), `${hostname().toUpperCase()}.local:1941`]) {
    assert.equal(await status(host), 200, host);
  }
  for (const host of ['tv.example', `${hostname()}.example`, 'gramtv.local.example:1941', 'localhost.example:1941', '192.0.2.1.example', 'me@127.0.0.1']) {
    assert.equal(await status(host), 403, host);
  }
  assert.equal((await raw(h, { path: '/', headers: { host: 'tv.example' } })).status, 403);
});

test('a change comes only from the page itself or from a program, and only as JSON', async (t) => {
  const h = await home(t);
  const { host } = new URL(h.url);
  const post = async (headers: Record<string, string>, body = '{}') =>
    (await raw(h, { method: 'POST', path: '/api/tv/next', headers: { 'content-type': 'application/json', ...headers }, body })).status;
  assert.equal(await post({}), 200);
  assert.equal(await post({ origin: `http://${host}`, 'sec-fetch-site': 'same-origin' }), 200);
  assert.equal(await post({ origin: 'http://tv.example' }), 403);
  assert.equal(await post({ origin: 'http://127.0.0.1:1' }), 403);
  assert.equal(await post({ origin: 'null' }), 403);
  assert.equal(await post({ 'sec-fetch-site': 'cross-site' }), 403);
  assert.equal(await post({ 'content-type': 'text/plain' }), 415);
  assert.equal(await post({ 'content-type': 'application/x-www-form-urlencoded' }, 'after=x'), 415);
  assert.equal(await post({ 'content-type': 'application/json; charset=utf-8' }), 200);
  assert.equal(await post({}, 'after=x'), 400);
  assert.equal(await post({}, '[1]'), 400);
  assert.equal(await post({}, 'null'), 400);
});

test('too much at once is refused, and the server lives on', async (t) => {
  const h = await home(t);
  const answer = await raw(h, {
    method: 'POST',
    path: '/api/tv/next',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ after: 'x'.repeat(70_000) }),
  });
  assert.equal(answer.status, 413);
  assert.equal((await raw(h, {})).status, 200);
});

test('a request reaches nothing but the page’s own files', async (t) => {
  const h = await home(t);
  assert.equal((await raw(h, { path: '/' })).status, 200);
  for (const path of ['/../package.json', '/..%2fpackage.json', '/%2e%2e/main.ts', '//etc/passwd', '/index.html/..', '/constructor', '/state.json', '/api/none']) {
    const { status, text } = await raw(h, { path });
    assert.ok(status === 404 || text.startsWith('<!doctype html>'), `${path}: ${status}`);
  }
  assert.equal((await raw(h, { path: 'http://tv.example/api/settings' })).status, 400);
  assert.equal((await raw(h, { method: 'DELETE', path: '/', headers: { 'content-type': 'application/json' } })).status, 404);
});

test('the page may show posters from the one site that has them, and nothing else from anywhere', async (t) => {
  const h = await home(t);
  const rules = (await fetch(h.url)).headers.get('content-security-policy')!.split('; ');
  assert.ok(rules.includes("default-src 'self'"));
  assert.ok(rules.includes("img-src 'self' https://images.metahub.space https://live.metahub.space"));
  assert.equal(rules.filter((rule) => /https?:|unsafe|data:|\*/.test(rule)).length, 1);
});
