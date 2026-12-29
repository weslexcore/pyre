// The files an email to Pyre Agent came with, made ready for the agent the
// way the chat's are (lib/knowledge/files): images and PDFs as file parts,
// text files as text, within the same count and size limits. The browser
// shrinks a photo before the chat sends it; an email arrives with whatever
// the phone took, so that happens here.
//
// Nothing here stops an email being answered: a file that cannot be used is
// named to the agent with the reason, so its answer can say so. Images in the
// body count too, except the ones in a quoted earlier email (the agent had
// those already) and ones as small as a signature's logo.
// Server-only.

import type { Resend } from 'resend';
import {
  type ChatFile,
  cleanFileName,
  isBinaryFileType,
  isTextFile,
  MAX_FILE_BYTES_TOTAL,
  MAX_FILES,
  MAX_TEXT_FILE_CHARS,
} from '@/lib/knowledge/files';
import { isForward, withoutQuotes } from './mailbox';

/** What Resend says about each attachment of a received email. */
export interface EmailAttachment {
  id: string;
  filename: string | null;
  size: number;
  content_type: string;
  content_id: string | null;
  content_disposition: string | null;
}

/** A file the agent does not get, and why, in words for the agent. */
export interface UnopenedFile {
  name: string;
  why: string;
}

export interface EmailFiles {
  files: ChatFile[];
  unopened: UnopenedFile[];
}

/** The most that is downloaded for one file; a photo this big still shrinks to fit. */
const MAX_DOWNLOAD_BYTES = 25_000_000;
/** All of an email's downloads together. */
const DOWNLOAD_TIMEOUT_MS = 15_000;
/** Longest side of an image sent to the agent. */
const IMAGE_MAX_SIDE = 1600;
/** An image already this small, in bytes and in pixels, goes as it is. */
const IMAGE_SMALL_BYTES = 700_000;
/** An image in the body with fewer pixels than this is a logo or an icon, not a photo. */
const LOGO_MAX_PIXELS = 200 * 200;

const TYPE_BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  pdf: 'application/pdf',
  txt: 'text/plain',
  log: 'text/plain',
  csv: 'text/csv',
  md: 'text/markdown',
  markdown: 'text/markdown',
  json: 'application/json',
};

/**
 * The type to treat a file as. Mail clients often send a plain
 * application/octet-stream, or Excel's type for a CSV, so a type the agent
 * cannot take gives way to the one the name says.
 */
export function attachmentType(name: string, contentType: string): string {
  const type = contentType.split(';')[0].trim().toLowerCase();
  if (type === 'image/jpg') return 'image/jpeg';
  if (isBinaryFileType(type) || (type && isTextFile(name, type))) return type;
  const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() ?? '';
  return TYPE_BY_EXTENSION[extension] ?? type;
}

interface Candidate {
  attachment: EmailAttachment;
  name: string;
  type: string;
  /** Shown in the body, not listed as an attachment. */
  inline: boolean;
}

/** The attachments worth opening: attached ones first, then images in the new part of the body. */
export function pickAttachments(
  attachments: readonly EmailAttachment[],
  email: { html: string | null; text: string | null; subject?: string | null }
): Candidate[] {
  const html = email.html ?? '';
  const forwarded = isForward(email.text ?? '', email.subject ?? '') || isForwardedHtml(html);
  const fresh = forwarded ? html : withoutQuotes(html);
  const picked = attachments.flatMap((attachment): Candidate[] => {
    const cid = attachment.content_id?.replace(/^<|>$/g, '');
    const shown = !!cid && html.includes(`cid:${cid}`);
    if (shown && !fresh.includes(`cid:${cid}`)) return [];
    const name = cleanFileName(attachment.filename ?? 'unnamed');
    return [
      {
        attachment,
        name,
        type: attachmentType(name, attachment.content_type ?? ''),
        inline: shown || attachment.content_disposition === 'inline',
      },
    ];
  });
  return [...picked.filter((c) => !c.inline), ...picked.filter((c) => c.inline)];
}

function isForwardedHtml(html: string): boolean {
  return /(-{2,}\s*Forwarded message\s*-{2,}|Begin forwarded message:)/i.test(html);
}

type Prepared = { file: ChatFile; bytes: number } | { why: string } | 'logo';

const dataUrl = (type: string, bytes: Buffer) => `data:${type};base64,${bytes.toString('base64')}`;

/** An image the model can take: its real type, upright, and no bigger than it needs to be. */
async function prepareImage(name: string, bytes: Buffer, inline: boolean): Promise<Prepared> {
  const { default: sharp } = await import('sharp');
  try {
    const { format, width, height, orientation } = await sharp(bytes).metadata();
    const type = `image/${format}`;
    if (!isBinaryFileType(type) || !width || !height) return { why: 'not an image I can open' };
    if (inline && width * height < LOGO_MAX_PIXELS) return 'logo';
    const small = Math.max(width, height) <= IMAGE_MAX_SIDE && bytes.length <= IMAGE_SMALL_BYTES;
    if (small && (orientation ?? 1) === 1) {
      return { file: { name, mediaType: type, data: dataUrl(type, bytes) }, bytes: bytes.length };
    }
    const shrunk = await sharp(bytes)
      .rotate()
      .resize(IMAGE_MAX_SIDE, IMAGE_MAX_SIDE, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 80 })
      .toBuffer();
    return {
      file: {
        name: `${name.replace(/\.[^.]+$/, '') || 'photo'}.jpg`,
        mediaType: 'image/jpeg',
        data: dataUrl('image/jpeg', shrunk),
      },
      bytes: shrunk.length,
    };
  } catch (error) {
    console.warn('[agent-email] could not read an image:', error);
    return { why: 'the image could not be read' };
  }
}

/** One downloaded file as the agent takes it, or why it cannot. Exported for tests. */
export async function prepareFile(
  candidate: Pick<Candidate, 'name' | 'type' | 'inline'>,
  bytes: Buffer
): Promise<Prepared> {
  const { name, type, inline } = candidate;
  if (bytes.length === 0) return { why: 'the file is empty' };
  if (type.startsWith('image/')) return prepareImage(name, bytes, inline);
  if (type === 'application/pdf') {
    // The model refuses the whole message over a PDF it cannot read.
    if (!bytes.subarray(0, 1024).includes('%PDF-')) return { why: 'not a readable PDF' };
    if (bytes.includes('/Encrypt')) return { why: 'the PDF is password-protected' };
    return { file: { name, mediaType: type, data: dataUrl(type, bytes) }, bytes: bytes.length };
  }
  const text = bytes.toString('utf8').replace(/\0/g, '').slice(0, MAX_TEXT_FILE_CHARS);
  if (!text.trim()) return { why: 'the file is empty' };
  return { file: { name, mediaType: type, text }, bytes: 0 };
}

const openable = (c: Candidate) => isBinaryFileType(c.type) || isTextFile(c.name, c.type);

/** Fetch and prepare the files of a received email. Never throws. */
export async function emailFiles(
  resend: Resend,
  emailId: string,
  email: {
    attachments?: EmailAttachment[] | null;
    html: string | null;
    text: string | null;
    subject?: string | null;
  }
): Promise<EmailFiles> {
  const candidates = pickAttachments(email.attachments ?? [], email);
  const files: ChatFile[] = [];
  const unopened: UnopenedFile[] = [];
  if (candidates.length === 0) return { files, unopened };

  const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
  const urls = new Map<string, string>();
  if (candidates.some(openable)) {
    try {
      const { data, error } = await resend.emails.receiving.attachments.list({
        emailId,
        limit: 100,
      });
      if (error || !data) throw new Error(error?.message ?? 'no attachments returned');
      for (const entry of data.data) urls.set(entry.id, entry.download_url);
    } catch (error) {
      console.warn('[agent-email] could not list the attachments:', error);
    }
  }

  let total = 0;
  for (const candidate of candidates) {
    const { attachment, name } = candidate;
    const skip = (why: string) => unopened.push({ name, why });
    if (!openable(candidate)) {
      skip('only JPEG, PNG, WebP and GIF images, PDFs and text files can be opened');
      continue;
    }
    if (files.length >= MAX_FILES) {
      skip(`only ${MAX_FILES} files can be opened per email`);
      continue;
    }
    const isPdf = candidate.type === 'application/pdf';
    if (attachment.size > (isPdf ? MAX_FILE_BYTES_TOTAL : MAX_DOWNLOAD_BYTES)) {
      skip('the file is too large');
      continue;
    }
    let bytes: Buffer;
    try {
      const url = urls.get(attachment.id);
      if (!url) throw new Error('no download link');
      const response = await fetch(url, { signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      bytes = Buffer.from(await response.arrayBuffer());
    } catch (error) {
      console.warn(`[agent-email] could not download an attachment of ${emailId}:`, error);
      skip('it could not be downloaded');
      continue;
    }
    let prepared: Prepared;
    try {
      prepared = await prepareFile(candidate, bytes);
    } catch (error) {
      console.error('[agent-email] could not prepare an attachment:', error);
      prepared = { why: 'the file could not be read' };
    }
    if (prepared === 'logo') continue;
    if ('why' in prepared) {
      skip(prepared.why);
    } else if (total + prepared.bytes > MAX_FILE_BYTES_TOTAL) {
      skip('the files together are too large');
    } else {
      total += prepared.bytes;
      files.push(prepared.file);
    }
  }
  return { files, unopened };
}
