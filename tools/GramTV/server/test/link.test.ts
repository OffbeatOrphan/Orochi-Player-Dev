import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { KEY } from './harness/hub.ts';
import { FERRY, HARBOR, home, LAMPS } from './harness/index.ts';

test('the install link is kept over a restart, and the page gets only where it leads', async (t) => {
  const h = await home(t);
  assert.equal((await h.get('/api/settings')).body.hub, null);

  const saved = await h.post('/api/hub-link', { link: `  ${h.hub.link}  ` });
  assert.equal(saved.status, 200);
  await h.restartServer();

  const settings = await h.get('/api/settings');
  assert.equal(settings.body.hub.host, h.hub.host);
  assert.equal(settings.body.hub.problem, null);
  assert.ok(!JSON.stringify([saved, settings]).includes(KEY));
});

test('the link may leave out /manifest.json', async (t) => {
  const h = await home(t);
  assert.equal((await h.post('/api/hub-link', { link: h.hub.link.replace('/manifest.json', '/') })).status, 200);
});

test('a link that does not lead to Codename: Kaiju is not kept, and the page says why', async (t) => {
  const h = await home(t);
  await h.connect();
  const refused = async (link: string, why: RegExp) => {
    const answer = await h.post('/api/hub-link', { link });
    assert.equal(answer.status, 400, link);
    assert.match(answer.body.error, why);
  };
  await refused('', /install link/);
  await refused('hello', /install link/);
  await refused('file:///etc/passwd', /install link/);
  await refused(h.hub.link.replace('http://', 'http://me:secret@'), /install link/);
  h.hub.manifest = 'another add-on';
  await refused(h.hub.link, /not .*Codename: Kaiju/);
  h.hub.manifest = 'refused';
  await refused(h.hub.link, /does not know/);
  h.hub.manifest = 'away';
  await refused(h.hub.link, /did not answer/);
  await h.hub.stop();
  await refused(h.hub.link, /did not answer/);
  assert.equal((await h.get('/api/settings')).body.hub.host, h.hub.host);
});

test('only its owner can read the state, and no half-written file stays behind', async (t) => {
  const h = await home(t);
  await h.connect();
  assert.deepEqual(readdirSync(h.folder), ['state.json']);
  assert.equal(statSync(join(h.folder, 'state.json')).mode & 0o777, 0o600);
  assert.ok(readFileSync(join(h.folder, 'state.json'), 'utf8').includes(KEY));
});

test('a show is put in the safety net and taken out of it', async (t) => {
  const h = await home(t);
  const net = async (show: unknown, on: unknown) => {
    const { status, body } = await h.post('/api/safety-net', { showId: show, on });
    return status === 200 ? body.safetyNet.map(({ name }: { name: string }) => name) : status;
  };
  assert.deepEqual(await net(HARBOR.id, true), ['Harbor Nights']);
  assert.deepEqual(await net(FERRY.id, true), ['Harbor Nights', 'Ferry Lane']);
  assert.deepEqual(await net(HARBOR.id, false), ['Ferry Lane']);
  assert.equal(await net('tt0000099', true), 404);
  assert.equal(await net(LAMPS.id, 'yes'), 400);
  assert.deepEqual((await h.get('/api/settings')).body.safetyNet, [{ id: FERRY.id, name: 'Ferry Lane', year: '1988' }]);
});
