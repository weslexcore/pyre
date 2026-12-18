// Reading a PDF off the public web for read_web_page (see ./web). Eve's
// web_fetch returns text, so a PDF needs its bytes fetched here, under the
// same rules web_fetch applies: https only, and never an address that is
// loopback, private, link-local or otherwise reserved. The check is made on
// the addresses the connection will actually use (a guarded DNS lookup on the
// dispatcher), and again on every redirect, so a public name that resolves or
// redirects inward is refused.

import { lookup } from 'node:dns';
import { BlockList, isIP } from 'node:net';
import { Agent, fetch as undiciFetch } from 'undici';
import { getDocumentProxy } from 'unpdf';
import { PDF_MAX_BYTES, PDF_MAX_PAGES_PER_CALL, PDF_TEXT_BUDGET, type PdfText } from './web';

const UNSAFE = 'The address is not on the public internet.';
const MAX_REDIRECTS = 5;
const FETCH_TIMEOUT_MS = 30_000;
const PARSE_TIMEOUT_MS = 25_000;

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
for (const [net, prefix] of [
  ['::', 127], // unspecified and loopback
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv6');
}

/** Whether an IP address is one a public web page can live at. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  if (family !== 6) return false;
  // IPv4 carried in IPv6 (::ffff:10.0.0.1, or its hex spelling): judge the IPv4 address.
  const mapped = /^::ffff:(.+)$/i.exec(address);
  if (mapped) {
    const tail = mapped[1];
    if (isIP(tail) === 4) return isPublicAddress(tail);
    const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(tail);
    if (!hex) return false;
    const high = Number.parseInt(hex[1], 16);
    const low = Number.parseInt(hex[2], 16);
    return isPublicAddress(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  }
  return !blocked.check(address, 'ipv6');
}

function assertPublicUrl(raw: string): URL {
  const url = new URL(raw);
  if (url.protocol !== 'https:') throw new Error('Only https:// addresses can be opened.');
  const host = url.hostname.replace(/^\[(.*)\]$/, '$1');
  if (isIP(host) !== 0 ? !isPublicAddress(host) : /(^|\.)localhost$/i.test(host)) {
    throw new Error(UNSAFE);
  }
  return url;
}

/** A dispatcher whose connections only ever go to public addresses. */
function publicOnlyAgent(): Agent {
  return new Agent({
    connect: {
      lookup(hostname, options, callback) {
        lookup(hostname, { all: true, verbatim: true }, (error, addresses) => {
          if (error) return callback(error, '', 0);
          if (addresses.length === 0 || addresses.some((a) => !isPublicAddress(a.address))) {
            return callback(new Error(UNSAFE), '', 0);
          }
          const family = (options as { family?: number }).family;
          const usable = family ? addresses.filter((a) => a.family === family) : addresses;
          if (usable.length === 0) return callback(new Error(UNSAFE), '', 0);
          if ((options as { all?: boolean }).all) {
            return (callback as unknown as (e: null, a: typeof usable) => void)(null, usable);
          }
          callback(null, usable[0].address, usable[0].family);
        });
      },
    },
  });
}

/** The bytes at a public https address, following redirects by hand, up to `maxBytes`. */
export async function fetchPublicBytes(
  rawUrl: string,
  maxBytes: number,
  signal?: AbortSignal
): Promise<{ bytes: Uint8Array; contentType: string }> {
  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const dispatcher = publicOnlyAgent();
  try {
    let url = assertPublicUrl(rawUrl);
    for (let hop = 0; ; hop++) {
      const response = await undiciFetch(url, {
        dispatcher,
        redirect: 'manual',
        signal: combined,
        headers: { Accept: 'application/pdf,*/*;q=0.5', 'User-Agent': 'Mozilla/5.0 (compatible)' },
      });
      const location = response.headers.get('location');
      if (location && response.status >= 300 && response.status < 400) {
        await response.body?.cancel().catch(() => {});
        if (hop >= MAX_REDIRECTS) throw new Error('Too many redirects.');
        url = assertPublicUrl(new URL(location, url).toString());
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new Error(`The site answered ${response.status}.`);
      }
      const declared = Number.parseInt(response.headers.get('content-length') ?? '', 10);
      if (Number.isFinite(declared) && declared > maxBytes) {
        await response.body?.cancel().catch(() => {});
        throw new Error('The file is too large to read.');
      }
      const chunks: Uint8Array[] = [];
      let size = 0;
      if (response.body) {
        for await (const chunk of response.body) {
          size += chunk.byteLength;
          if (size > maxBytes) throw new Error('The file is too large to read.');
          chunks.push(chunk);
        }
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      return { bytes, contentType: response.headers.get('content-type') ?? '' };
    }
  } finally {
    await dispatcher.close().catch(() => {});
  }
}

/**
 * The text of a PDF from `fromPage`, page by page under a "--- page N ---"
 * line, until the text budget or the page cap is reached.
 */
export async function pdfTextFrom(bytes: Uint8Array, fromPage: number): Promise<PdfText> {
  if (String.fromCharCode(...bytes.subarray(0, 5)) !== '%PDF-') {
    throw new Error('The file is not a PDF.');
  }
  // One oversized embedded image must not be able to allocate gigabytes.
  const pdf = await getDocumentProxy(bytes, { maxImageSize: 16_777_216 });
  try {
    const totalPages = pdf.numPages;
    const parts: string[] = [];
    let used = 0;
    let last = fromPage - 1;
    const deadline = Date.now() + PARSE_TIMEOUT_MS;
    for (let page = fromPage; page <= totalPages && page < fromPage + PDF_MAX_PAGES_PER_CALL; page++) {
      const content = await (await pdf.getPage(page)).getTextContent();
      let text = '';
      for (const item of content.items) {
        if (!('str' in item)) continue;
        text += item.str + (item.hasEOL ? '\n' : '');
      }
      text = text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
      // Always return the first page asked for, cut if it alone is over budget.
      if (parts.length > 0 && used + text.length > PDF_TEXT_BUDGET) break;
      parts.push(`--- page ${page} ---\n${text.slice(0, PDF_TEXT_BUDGET)}`);
      used += text.length;
      last = page;
      if (used >= PDF_TEXT_BUDGET || Date.now() > deadline) break;
    }
    // Pages with no text at all (a scan) read as nothing, not as page markers.
    return { totalPages, fromPage, toPage: last, text: used > 0 ? parts.join('\n\n') : '' };
  } finally {
    // Frees the parsed document; a build without destroy() just lets it go.
    try {
      await (pdf as { destroy?: () => Promise<void> | void }).destroy?.();
    } catch {
      // nothing to do: the bytes are dropped with the request either way
    }
  }
}

/** read_web_page's PDF reader: fetch under the public-address rules, then the text. */
export async function readPublicPdf(
  url: string,
  fromPage: number,
  signal?: AbortSignal
): Promise<PdfText> {
  const { bytes } = await fetchPublicBytes(url, PDF_MAX_BYTES, signal);
  return pdfTextFrom(bytes, fromPage);
}
