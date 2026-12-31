// Where the TV gets the subtitle of a Play.
import type { Parts } from '../app.ts';
import { Refusal, Text } from '../http.ts';
import type { Routes } from '../http.ts';

export const subtitlePath = (playId: string) => `/api/tv/subtitle/${playId}`;

export function subtitleRoutes({ subtitles }: Parts): Routes {
  return {
    'GET /api/tv/subtitle/*': ({ last }) => {
      const text = subtitles.text(last);
      if (!text) throw new Refusal(404, 'That Play has no subtitle.');
      return new Text('application/x-subrip; charset=utf-8', text);
    },
  };
}
