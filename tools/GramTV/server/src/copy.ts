// What can be known of the copy that is played, from the two ends of its file.
import { readBytes } from './ask.ts';

/** What the OpenSubtitles hash is made of, at each end of the file. */
const END_BYTES = 64 * 1024;

export interface FileFacts {
  /** The file as OpenSubtitles knows it. */
  hash: string;
  bytes: number;
}

/** Reads the first and the last 64 KB, one after the other. `null` when the file does not give them. */
export async function readFile(url: string, stop: AbortSignal): Promise<FileFacts | null> {
  try {
    const first = await part(url, 0, stop);
    if (!first || first.of < END_BYTES * 2) return null;
    const last = await part(url, first.of - END_BYTES, stop);
    return last && last.of === first.of ? { hash: hashOf(first.data, last.data, first.of), bytes: first.of } : null;
  } catch {
    return null;
  }
}

async function part(url: string, from: number, stop: AbortSignal): Promise<{ data: Buffer; of: number } | null> {
  const headers = { range: `bytes=${from}-${from + END_BYTES - 1}` };
  const answer = await fetch(url, { headers, redirect: 'manual', signal: stop });
  const range = /^bytes (\d+)-\d+\/(\d+)$/.exec(answer.headers.get('content-range') ?? '');
  if (answer.status !== 206 || Number(range?.[1]) !== from) {
    await answer.body?.cancel();
    return null;
  }
  const data = await readBytes(answer, END_BYTES);
  return data?.length === END_BYTES ? { data, of: Number(range![2]) } : null;
}

/** The file's size and every 8 bytes of both ends as one number, added up, of which 64 bits are kept. */
function hashOf(first: Buffer, last: Buffer, bytes: number): string {
  let sum = BigInt(bytes);
  for (const end of [first, last]) {
    for (let at = 0; at < END_BYTES; at += 8) sum += end.readBigUInt64LE(at);
  }
  return BigInt.asUintN(64, sum).toString(16).padStart(16, '0');
}
