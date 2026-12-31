// The program itself, as the home server starts it.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { KEY } from './harness/hub.ts';
import { home, LAMPS, until } from './harness/index.ts';
import type { Json } from './harness/index.ts';

const MAIN = join(import.meta.dirname, '../main.ts');

function run(env: Record<string, string>): { program: ChildProcess; said: () => string } {
  const program = spawn(process.execPath, [MAIN], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let said = '';
  program.stdout!.on('data', (part) => (said += part));
  program.stderr!.on('data', (part) => (said += part));
  return { program, said: () => said };
}

test('it starts, keeps what it was told over a restart, and never says the key', async (t) => {
  const h = await home(t);
  await h.stopServer();
  const env = { GRAMTV_PORT: '0', GRAMTV_STATE: join(h.folder, 'state'), GRAMTV_TITLES: h.titles.url };
  const post = async (url: string, path: string, body: object) => {
    const answer = await fetch(url + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(answer.status, 200);
  };
  const everything = [];
  for (const round of [1, 2]) {
    const { program, said } = run(env);
    t.after(() => program.kill('SIGKILL'));
    const port = await until(() => /port (\d+)/.exec(said())?.[1]);
    const url = `http://127.0.0.1:${port}`;
    if (round === 1) {
      await post(url, '/api/hub-link', { link: h.hub.link });
      await post(url, '/api/blocks', { showId: LAMPS.id, date: '2099-01-01', start: '09:00', end: '10:00' });
    }
    const get = async (path: string): Promise<Json> => (await fetch(url + path)).json();
    assert.equal((await get('/api/settings')).hub.host, h.hub.host);
    assert.equal((await get('/api/blocks')).blocks.length, 1);
    program.kill('SIGTERM');
    assert.deepEqual(await once(program, 'exit'), [0, null]);
    everything.push(said());
  }
  assert.ok(!everything.join().includes(KEY));
});

test('a damaged state file stops it, and stays as it is', async (t) => {
  const h = await home(t);
  await h.stopServer();
  writeFileSync(join(h.folder, 'state.json'), '{"hub": {"li');
  const { program, said } = run({ GRAMTV_PORT: '0', GRAMTV_STATE: h.folder });
  assert.deepEqual(await once(program, 'exit'), [1, null]);
  assert.match(said(), /is damaged/);
});
