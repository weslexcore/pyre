// Photos from the public web that Pyre Agent put in an answer or a comment
// (/api/admin/web-image?u=<address>&s=<signature>). The agent's web tools
// sign the address of each image a search returned or a page held
// (apps/agents/agent/lib/knowledge/web-image.ts: change the two together),
// so this serves only images the tools came across, never an address
// somebody, or a page talking the agent into it, made up.
//
// The image is fetched here rather than by the reader's browser, so its host
// learns nothing about who is looking. The fetch goes only to public https
// addresses, checked on the address the connection really uses and again on
// every redirect, and only picture types a browser draws come back.
// Server-only.

import { createHmac, timingSafeEqual } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns';
import type { IncomingMessage } from 'node:http';
import { request } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

/** A function's response may be 4.5 MB at most. */
export const MAX_WEB_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_URL_LENGTH = 2000;
const MAX_REDIRECTS = 4;
const TIMEOUT_MS = 12_000;

/** Never SVG: it can carry script. */
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'];

const secretOf = (): string | undefined =>
  import.meta.env.AGENT_API_SECRET ?? process.env.AGENT_API_SECRET;

export function webImageSignature(url: string, secret: string): string {
  return createHmac('sha256', secret).update(`web-image\n${url}`).digest('base64url').slice(0, 22);
}

/** The image address these parameters ask for, or null unless the agent's tools signed it. */
export function signedWebImageUrl(
  params: URLSearchParams,
  secret: string | undefined = secretOf()
): string | null {
  const url = params.get('u') ?? '';
  const given = Buffer.from(params.get('s') ?? '');
  if (!secret || !url || url.length > MAX_URL_LENGTH) return null;
  const expected = Buffer.from(webImageSignature(url, secret));
  return given.length === expected.length && timingSafeEqual(given, expected) ? url : null;
}

const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4');
}

/**
 * Whether an address is on the public internet. IPv6 is held to the global
 * range (2000::/3) less its documentation, tunnelling and special-purpose
 * blocks, which also leaves out every way of writing an IPv4 address in it.
 */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  if (family !== 6) return false;
  return globalV6.check(address, 'ipv6') && !specialV6.check(address, 'ipv6');
}
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
const specialV6 = new BlockList();
specialV6.addSubnet('2001::', 23, 'ipv6');
specialV6.addSubnet('2001:db8::', 32, 'ipv6');
specialV6.addSubnet('2002::', 16, 'ipv6');

/** The https URL to fetch, or null for one that is not plainly public. */
export function publicHttpsUrl(raw: string, base?: string): URL | null {
  let url: URL;
  try {
    url = new URL(raw, base);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  const host = url.hostname.replace(/^\[(.*)\]$/, '$1');
  // A literal address skips the lookup below, so it is judged here.
  if (isIP(host) !== 0) return isPublicAddress(host) ? url : null;
  return host.includes('.') ? url : null;
}

/** DNS for the connection itself: a name that resolves inward is refused. */
const publicLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, '', 0);
    const [first] = addresses;
    if (!first || addresses.some((entry) => !isPublicAddress(entry.address))) {
      return callback(new Error('Not a public address'), '', 0);
    }
    if (options.all) return callback(null, addresses);
    callback(null, first.address, first.family);
  });
};

function get(url: URL, signal: AbortSignal): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    request(
      url,
      {
        lookup: publicLookup,
        signal,
        headers: { Accept: IMAGE_TYPES.join(','), 'User-Agent': 'Mozilla/5.0 (compatible)' },
      },
      resolve
    )
      .on('error', reject)
      .end();
  });
}

export interface WebImageFile {
  bytes: Uint8Array<ArrayBuffer>;
  type: string;
}

/** The image at a public address. Throws, with a reason for the log, when there is none to show. */
export async function fetchWebImage(address: string): Promise<WebImageFile> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let url = publicHttpsUrl(address);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (!url) throw new Error('Not a public https address');
    const response = await get(url, signal);
    const status = response.statusCode ?? 0;
    if (status >= 300 && status < 400 && response.headers.location) {
      response.destroy();
      url = publicHttpsUrl(response.headers.location, url.toString());
      continue;
    }
    const type = (response.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (status !== 200 || !IMAGE_TYPES.includes(type)) {
      response.destroy();
      throw new Error(status === 200 ? `Not a picture (${type})` : `The site answered ${status}`);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > MAX_WEB_IMAGE_BYTES) {
        response.destroy();
        throw new Error('Too large');
      }
      chunks.push(chunk);
    }
    return { bytes: new Uint8Array(Buffer.concat(chunks)), type };
  }
  throw new Error('Too many redirects');
}
