// Asking another computer, with a limit on the size of what comes back.

/** The JSON of an answer, or `undefined` when it is too large, cut off or none. */
export async function readJson(answer: Response, limit: number): Promise<unknown> {
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const part of answer.body ?? []) {
      size += part.length;
      if (size > limit) return undefined;
      parts.push(part);
    }
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch {
    return undefined;
  }
}

/** A field of something that came from outside. */
export function field(from: unknown, name: string): unknown {
  return typeof from === 'object' && from !== null ? (from as Record<string, unknown>)[name] : undefined;
}

/** A text from outside, on one line and not longer than `most`. */
export function textOf(from: unknown, most: number): string {
  return typeof from === 'string' ? from.replace(/\s+/g, ' ').trim().slice(0, most) : '';
}
