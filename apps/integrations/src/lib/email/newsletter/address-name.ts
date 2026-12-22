import { encodeForAddress } from '@/lib/email/journeys/merge-fields';

// A first name inside a link or image address, in the render every newsletter
// copy is made from. Letters and digits only, since Markdown, URL parsing and
// HTML all leave those as they are; the fallback is held in hex.

const PLACEHOLDER_RE = /PYRENAME((?:[0-9A-F]{2})*)X/gi;

export const addressName = (fallback: string): string =>
  `PYRENAME${[...encodeForAddress(fallback)]
    .map((c) => c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'))
    .join('')}X`;

export const fillAddressNames = (text: string, name: string | undefined): string =>
  text.replace(PLACEHOLDER_RE, (_, hex: string) =>
    name
      ? encodeForAddress(name)
      : (hex.match(/../g) ?? []).map((pair) => String.fromCharCode(parseInt(pair, 16))).join('')
  );

export const withoutAddressNames = (text: string): string => text.replace(PLACEHOLDER_RE, '');
