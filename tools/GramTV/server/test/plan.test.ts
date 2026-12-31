// What "Build my week" keeps for the next time.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FERRY, home, LAMPS } from './harness/index.ts';

test('the shows, their marks and the hours are there again after a restart', async (t) => {
  const h = await home(t);
  const hours = { from: '09:00', to: '23:00', peakFrom: '18:00', peakTo: '20:00', inARow: 2 };
  assert.deepEqual((await h.get('/api/plan')).body, { shows: [], from: '08:00', to: '22:00', peakFrom: '17:00', peakTo: '21:00', inARow: 1, breakMinutes: 3 });
  const shows = [
    { id: LAMPS.id, isFavorite: true, mustWatch: null },
    { id: FERRY.id, isFavorite: false, mustWatch: { start: '18:30', days: [0, 4] } },
  ];
  assert.equal((await h.post('/api/plan', { shows, ...hours })).status, 200);
  await h.restartServer();
  assert.deepEqual((await h.get('/api/plan')).body, {
    shows: [
      { ...shows[0], name: 'The Lamp Makers', year: '1974', minutes: 22 },
      { ...shows[1], name: 'Ferry Lane', year: '1988', minutes: 22 },
    ],
    ...hours,
    breakMinutes: 3,
  });
  for (const bad of [
    { from: '9' },
    { inARow: 4 },
    { shows: 'all' },
    { shows: [null] },
    { shows: [{ ...shows[0], isFavorite: 1 }] },
    { shows: [{ ...shows[0], mustWatch: { start: '18:30', days: [] } }] },
    { shows: [{ ...shows[0], mustWatch: { start: '18:30', days: [7] } }] },
    { shows: [{ ...shows[0], id: '../x' }] },
  ]) assert.equal((await h.post('/api/plan', { shows, ...hours, ...bad })).status, 400, JSON.stringify(bad));
  assert.equal((await h.get('/api/plan')).body.shows.length, 2);
});
