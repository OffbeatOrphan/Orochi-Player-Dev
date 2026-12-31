// Asking another computer, with a limit on the size of what comes back.

/** What an answer holds, or `undefined` when it is too large or cut off. */
export async function readBytes(answer: Response, limit: number): Promise<Buffer | undefined> {
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const part of answer.body ?? []) {
      size += part.length;
      if (size > limit) return undefined;
      parts.push(part);
    }
    return Buffer.concat(parts);
  } catch {
    return undefined;
  }
}

/** The JSON of an answer, or `undefined` when it is too large, cut off or none. */
export async function readJson(answer: Response, limit: number): Promise<unknown> {
  try {
    return JSON.parse((await readBytes(answer, limit))?.toString('utf8') ?? '');
  } catch {
    return undefined;
  }
}

/** A field of something that came from outside. */
export function field(from: unknown, name: string): unknown {
  return typeof from === 'object' && from !== null && Object.hasOwn(from, name)
    ? (from as Record<string, unknown>)[name]
    : undefined;
}

/** A text from outside, on one line, without control or formatting characters, and not longer than `most`. */
export function textOf(from: unknown, most: number): string {
  return typeof from === 'string'
    ? from.replace(/\s+/g, ' ').replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, most)
    : '';
}
