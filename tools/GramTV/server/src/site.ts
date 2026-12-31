// Asking a public site or its siblings, never another site or the home network.
import { lookup } from 'node:dns';
import type { LookupAddress, LookupOptions } from 'node:dns';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';

const LOCAL_TLDS = new Set(['local', 'localhost', 'arpa', 'internal', 'lan', 'home']);
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 3;

export type Resolver = (
  hostname: string,
  options: LookupOptions & { all: true },
  callback: (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
) => void;

export interface SiteAnswer {
  status: number;
  location?: string;
  body?: Buffer;
}

export interface SiteOptions {
  resolve?: Resolver;
  /** Test hook: answers a single GET after URL and public-IP checks have passed. */
  send?: (url: URL, signal: AbortSignal) => Promise<SiteAnswer | undefined>;
}

/** Whether `url` is an https address in the same public site family as `base`. */
export function siblingUrl(base: URL, url: URL): boolean {
  if (url.protocol !== 'https:' || url.username || url.password || base.port || url.port) return false;
  const baseHost = bareHost(base.hostname);
  const nextHost = bareHost(url.hostname);
  if (isIP(baseHost) || isIP(nextHost)) return false;
  const parts = baseHost.split('.');
  if (parts.length < 2 || parts.some((part) => !part) || LOCAL_TLDS.has(parts.at(-1)!)) return false;
  const site = parts.slice(-2).join('.');
  return nextHost === site || nextHost.endsWith(`.${site}`);
}

/** An absolute address a site named, on its own host or on an https sibling of the same family. */
export function sameSiteUrl(base: URL, named: string): string | null {
  const url = URL.parse(named);
  if (!url || url.username || url.password) return null;
  if (url.protocol === base.protocol && url.host === base.host) return url.href;
  return siblingUrl(base, url) ? url.href : null;
}

/** Whether an IP literal is globally routable (never loopback, home-network private, link-local, CGNAT, or multicast). */
export function isPublicIp(ip: string): boolean {
  const bare = ip.split('%')[0]!.toLowerCase();
  const kind = isIP(bare);
  if (kind === 4) {
    const [a, b, c] = bare.split('.').map(Number) as [number, number, number, number];
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && (b === 168 || (b === 0 && c === 0))) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    return true;
  }
  if (kind === 6) {
    const groups = parseIpv6(bare);
    if (!groups) return false;
    const allZeroPrefix = groups.slice(0, 7).every((g) => g === 0);
    if (allZeroPrefix && (groups[7] === 0 || groups[7] === 1)) return false;
    if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
      const v4 = `${groups[6]! >> 8}.${groups[6]! & 0xff}.${groups[7]! >> 8}.${groups[7]! & 0xff}`;
      return isPublicIp(v4);
    }
    if (groups[0] === 0x0064 && groups[1] === 0xff9b) return false;
    if (groups[0] === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) return false;
    if ((groups[0]! & 0xfe00) === 0xfc00 || (groups[0]! & 0xffc0) === 0xfe80 || (groups[0]! & 0xff00) === 0xff00) return false;
    return true;
  }
  return false;
}

/**
 * Reads bytes from `href` under `base`, enforcing a byte limit and checking resolved IPs on any sibling host.
 * Follows at most 3 redirects, and only to https addresses in the same public site family whose resolved IPs are public.
 */
export async function readSiteBytes(
  base: URL,
  href: string,
  limit: number,
  signal: AbortSignal,
  options?: SiteOptions,
): Promise<Buffer | undefined> {
  const start = URL.parse(href);
  if (!start || start.username || start.password) return undefined;
  const onBase = start.protocol === base.protocol && start.host === base.host;
  if (!onBase && !siblingUrl(base, start)) return undefined;

  let current = start;
  let publicOnly = !onBase;
  for (let hops = 0; hops <= MAX_REDIRECTS; hops++) {
    if (signal.aborted) return undefined;
    const answer = await readOne(current, limit, signal, publicOnly, options);
    if (!answer) return undefined;
    if (REDIRECTS.has(answer.status)) {
      if (hops === MAX_REDIRECTS || !answer.location) return undefined;
      const next = URL.parse(answer.location, current);
      if (!next || !siblingUrl(base, next)) return undefined;
      current = next;
      publicOnly = true;
      continue;
    }
    if (answer.status < 200 || answer.status >= 300 || !answer.body || answer.body.length > limit) return undefined;
    return answer.body;
  }
  return undefined;
}

export async function readSiteText(
  base: URL,
  href: string,
  limit: number,
  signal: AbortSignal,
  options?: SiteOptions,
): Promise<string | undefined> {
  return (await readSiteBytes(base, href, limit, signal, options))?.toString('utf8');
}

export async function readSiteJson(
  base: URL,
  href: string,
  limit: number,
  signal: AbortSignal,
  options?: SiteOptions,
): Promise<unknown> {
  const text = await readSiteText(base, href, limit, signal, options);
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function readOne(
  url: URL,
  limit: number,
  signal: AbortSignal,
  publicOnly: boolean,
  options?: SiteOptions,
): Promise<SiteAnswer | undefined> {
  const checkedLookup = makeCheckedLookup(options?.resolve ?? (lookup as Resolver));
  if (options?.send) {
    return (async () => {
      if (publicOnly) {
        const ok = await new Promise<boolean>((done) =>
          checkedLookup(bareHost(url.hostname), { all: true }, (err) => done(!err)),
        );
        if (!ok || signal.aborted) return undefined;
      }
      try {
        return await options.send!(url, signal);
      } catch {
        return undefined;
      }
    })();
  }
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((finish) => {
    let settled = false;
    const done = (answer: SiteAnswer | undefined) => {
      if (settled) return;
      settled = true;
      finish(answer);
    };
    const req = send(
      url,
      { method: 'GET', lookup: publicOnly ? (checkedLookup as typeof lookup) : undefined, signal },
      (res) => {
        res.on('error', () => done(undefined));
        const status = res.statusCode ?? 0;
        if (REDIRECTS.has(status)) {
          const location = typeof res.headers.location === 'string' ? res.headers.location : undefined;
          done({ status, location });
          req.destroy();
          return;
        }
        if (status < 200 || status >= 300) {
          done({ status });
          req.destroy();
          return;
        }
        const declared = Number(res.headers['content-length']);
        if (Number.isFinite(declared) && declared > limit) {
          done(undefined);
          req.destroy();
          return;
        }
        const parts: Buffer[] = [];
        let size = 0;
        res.on('data', (part: Buffer) => {
          size += part.length;
          if (size > limit) {
            done(undefined);
            req.destroy();
            return;
          }
          parts.push(part);
        });
        res.on('end', () => done({ status, body: Buffer.concat(parts) }));
      },
    );
    req.on('error', () => done(undefined));
    req.end();
  });
}

function makeCheckedLookup(resolve: Resolver) {
  return (
    host: string,
    options: LookupOptions,
    done: (error: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
  ) => {
    resolve(host, { ...options, all: true }, (error, addresses) => {
      if (error) return done(error, '');
      const list = Array.isArray(addresses) ? addresses : [];
      if (!list.length || list.some(({ address }) => !isPublicIp(address))) {
        return done(new Error('Site address resolved to a non-public IP.'), '');
      }
      if (options.all) done(null, list);
      else done(null, list[0]!.address, list[0]!.family);
    });
  };
}

function bareHost(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
}

function parseIpv6(text: string): number[] | null {
  let normalized = text;
  const v4Tail = /:(\d+\.\d+\.\d+\.\d+)$/.exec(normalized);
  if (v4Tail) {
    if (isIP(v4Tail[1]!) !== 4) return null;
    const [a, b, c, d] = v4Tail[1]!.split('.').map(Number) as [number, number, number, number];
    normalized = `${normalized.slice(0, v4Tail.index)}:${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = normalized.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves[1] ? halves[1].split(':') : [];
  const missing = 8 - left.length - right.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const full = [...left, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...right];
  if (full.length !== 8) return null;
  return full.map((part) => parseInt(part, 16));
}
