// The web server: who may ask, what a request may hold, and the page's files.
import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import { hostname } from 'node:os';
import { extname, join } from 'node:path';

export interface Call {
  query: URLSearchParams;
  /** The JSON object that was sent, empty for a GET. */
  body: Record<string, unknown>;
  /** What stands in the place of the `*` of a route, as it was sent. */
  last: string;
}

/** Given by a route whose answer is no JSON. */
export class Text {
  readonly type: string;
  readonly data: Buffer;
  constructor(type: string, data: Buffer) {
    this.type = type;
    this.data = data;
  }
}

/** By method and path, as `POST /api/blocks`; its last part can be `*`, for any. What one gives is the JSON of the answer. */
export type Routes = Record<string, (call: Call) => unknown>;

/** Thrown for an answer that says no. The page shows `message` as it is. */
export class Refusal extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const MOST_BYTES = 64 * 1024;

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};

/** The only other places the page gets anything from: the posters of the shows. The first sends some on to the second. */
const POSTERS = 'https://images.metahub.space https://live.metahub.space';

const HEADERS = {
  'cache-control': 'no-store',
  'content-security-policy': `default-src 'self'; img-src 'self' ${POSTERS}; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
};

export function webServer(routes: Routes, webFolder: string, redact: (text: string) => string = (text) => text): Server {
  const files = pageFiles(webFolder);
  const handlers = new Map(Object.entries(routes));

  const server = createServer({ requestTimeout: 30_000, headersTimeout: 10_000 }, async (request, response) => {
    try {
      const url = checkedUrl(request);
      const file = request.method === 'GET' || request.method === 'HEAD' ? files.get(url.pathname) : undefined;
      if (file) return send(response, 200, file.type, file.data);
      const [, folder, last = ''] = /^(.*\/)([^/]*)$/.exec(url.pathname) ?? [];
      const handler = handlers.get(`${request.method} ${url.pathname}`) ?? handlers.get(`${request.method} ${folder}*`);
      if (!handler) throw new Refusal(404, 'There is nothing here.');
      const body = request.method === 'GET' ? {} : await readBody(request);
      const answer = await handler({ query: url.searchParams, body, last });
      if (answer instanceof Text) send(response, 200, answer.type, answer.data);
      else sendJson(response, 200, answer);
    } catch (error) {
      if (response.destroyed) return;
      if (error instanceof Refusal) return sendJson(response, error.status, { error: error.message });
      // Only the redacted stack: an error's message or fields can hold an address with the key in it.
      console.error(error instanceof Error ? redact(error.stack ?? error.message) : 'An unknown error.');
      sendJson(response, 500, { error: 'Something went wrong in GramTV. Its log says more.' });
    }
  });
  server.maxConnections = 200;
  return server;
}

/** The files of the page by the address each has. A request only picks from these, so its text never becomes a path. */
function pageFiles(folder: string): Map<string, { type: string; data: Buffer }> {
  const files = new Map<string, { type: string; data: Buffer }>();
  for (const name of readdirSync(folder)) {
    const type = TYPES[extname(name)];
    if (type) files.set(name === 'index.html' ? '/' : `/${name}`, { type, data: readFileSync(join(folder, name)) });
  }
  return files;
}

/**
 * Refuses what another site's page can make a browser of this home do. Such a page can point its own name at this
 * computer, but then the browser sends that name as the Host; and it can send a change here, but then the browser says
 * where it comes from. The TV sends no Origin.
 */
function checkedUrl(request: IncomingMessage): URL {
  const host = request.headers.host?.toLowerCase() ?? '';
  const url = /^(\[[\da-f:.]+\]|[a-z\d.-]+)(:\d+)?$/.test(host) ? URL.parse(`http://${host}`) : null;
  if (!url || !isOwnName(url.hostname)) throw new Refusal(403, 'GramTV answers only under this computer’s name or address.');
  const asked = request.url?.startsWith('/') ? URL.parse(`http://gramtv${request.url}`) : null;
  if (!asked) throw new Refusal(400, 'That address cannot be read.');
  const isChange = request.method !== 'GET' && request.method !== 'HEAD';
  if (isChange || asked.pathname.startsWith('/api/')) {
    const { origin, 'sec-fetch-site': site } = request.headers;
    if ((origin !== undefined && origin.toLowerCase() !== `http://${host}`) || (site && site !== 'same-origin' && site !== 'none')) {
      throw new Refusal(403, 'GramTV’s API answers only GramTV’s own page.');
    }
  }
  if (isChange && !/^application\/json *(;|$)/i.test(request.headers['content-type'] ?? '')) {
    throw new Refusal(415, 'GramTV takes only JSON.');
  }
  return asked;
}

function isOwnName(name: string): boolean {
  const own = hostname().toLowerCase();
  return isIP(name.replace(/^\[|\]$/g, '')) !== 0 || ['localhost', 'gramtv.local', own, `${own}.local`].includes(name);
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const declared = Number(request.headers['content-length']);
  if (Number.isFinite(declared) && declared > MOST_BYTES) throw new Refusal(413, 'That is too much at once.');
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > MOST_BYTES) throw new Refusal(413, 'That is too much at once.');
    parts.push(part);
  }
  try {
    const body: unknown = JSON.parse(Buffer.concat(parts).toString('utf8'));
    if (typeof body === 'object' && body !== null && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch {
    // Said below.
  }
  throw new Refusal(400, 'GramTV takes only a JSON object.');
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  // The rest of a request that was refused half-way is not read.
  if (status === 413) response.setHeader('connection', 'close');
  send(response, status, 'application/json; charset=utf-8', Buffer.from(JSON.stringify(body)));
}

function send(response: ServerResponse, status: number, type: string, data: Buffer): void {
  response.writeHead(status, { ...HEADERS, 'content-type': type, 'content-length': data.length });
  response.end(data);
}
