// Starts GramTV's schedule server. README.md says what the settings from outside are.
import { homedir } from 'node:os';
import { join } from 'node:path';

import { start } from './src/app.ts';
import { OPENSUBTITLES } from './src/subtitles.ts';
import { CINEMETA } from './src/titles.ts';

const { GRAMTV_PORT, GRAMTV_STATE, GRAMTV_TITLES, GRAMTV_SUBTITLES } = process.env;

try {
  const app = await start({
    folder: GRAMTV_STATE || join(homedir(), '.local/state/gramtv'),
    port: Number(GRAMTV_PORT || 1941),
    titlesUrl: GRAMTV_TITLES || CINEMETA,
    subtitlesUrl: GRAMTV_SUBTITLES || OPENSUBTITLES,
    clock: { now: () => Date.now() },
  });
  console.log(`GramTVServer is on at port ${new URL(app.url).port}.`);
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.once(signal, () => void app.stop().then(() => process.exit(0)));
  }
} catch (error) {
  console.error(`GramTV could not start: ${(error as Error).message}`);
  process.exit(1);
}
