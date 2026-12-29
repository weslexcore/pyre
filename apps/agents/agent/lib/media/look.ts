// Seeing the files people attach in Pyre: the photos, video and documents on
// shift notes, tasks, lost and found items and in the SOP library. Both the
// knowledge assistant (look_at_media) and the shift-note suggester
// (look_at_attachment) come through here, after their own access checks.
//
// The agent's models see images and read text, but not video, and not every
// photo format a phone takes. So each file is turned into what the model can
// take in:
//
// - a JPEG, PNG, WebP or GIF small enough to send goes to the model as the
//   image itself (a tool result content part), so it looks at the pixels;
// - a PDF goes as its text, or, when it has none (a scan), as the PDF itself
//   if it is small enough;
// - a video, an iPhone HEIC photo, or an image too big to send is watched by
//   a vision model (VISION_MODEL, through AI Gateway) that writes down what is
//   seen and heard, and the agent reads that description.
//
// A content-part image stays in the session's history and is re-sent with
// every later model call, so images go at most once per call and capped at
// IMAGE_INLINE_MAX_BYTES (eve warns above 3 MiB).

import { generateText } from 'ai';
import { pdfTextFrom } from '../knowledge/web-pdf';

/** Watches video and the photos the agent's own model cannot take. Accepts video input. */
export const VISION_MODEL = 'google/gemini-3.8-flash';

/** The largest image sent to the model as itself; bigger ones are described. */
export const IMAGE_INLINE_MAX_BYTES = 3_000_000;
/** The largest scanned PDF sent to the model as itself. */
export const PDF_INLINE_MAX_BYTES = 3_000_000;
/** The largest file fetched at all: the media buckets' own ceiling. */
export const MEDIA_MAX_BYTES = 52_428_800;
/** How much of a PDF's text is handed over. */
const PDF_TEXT_MAX_CHARS = 30_000;
const DESCRIBE_TIMEOUT_MS = 90_000;
/** Room for a full page of rows: a count sheet is copied out, not summed up. */
const DESCRIBE_MAX_OUTPUT_TOKENS = 8_000;
const FETCH_TIMEOUT_MS = 30_000;

/** Image types the agent's models take as pixels. */
const INLINE_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
/** What the vision model can watch or look at. */
const DESCRIBABLE_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/heic',
  'image/heif',
  'video/mp4',
  'video/quicktime',
  'video/webm',
]);

/** A stored file, as the access check found it. */
export interface MediaFile {
  fileName: string;
  mimeType: string;
  /** What the file is attached to, in words: "Shift note, 2026-12-20: heater short-cycling". */
  about: string;
}

/** How a file is to be taken in. */
export type LookPlan = 'image' | 'pdf' | 'describe' | 'unsupported';

/** Normalizes a MIME type: lower case, no parameters. */
export function baseMime(mime: string): string {
  return mime.split(';')[0].trim().toLowerCase();
}

/** How a file of this type and size reaches the model. */
export function planLook(mimeType: string, sizeBytes: number): LookPlan {
  const mime = baseMime(mimeType);
  if (sizeBytes > MEDIA_MAX_BYTES) return 'unsupported';
  if (INLINE_IMAGE_TYPES.has(mime) && sizeBytes <= IMAGE_INLINE_MAX_BYTES) return 'image';
  if (mime === 'application/pdf') return 'pdf';
  if (DESCRIBABLE_TYPES.has(mime)) return 'describe';
  return 'unsupported';
}

/**
 * What a look gives the model. `file` is base64, sent as a content part;
 * everything else is plain text it reads. Kept JSON so it survives eve's
 * durable boundary.
 */
export type Look =
  | { seen: 'image'; mediaType: string; note: string; file: string }
  | { seen: 'pdf'; mediaType: 'application/pdf'; note: string; file: string }
  | { seen: 'text'; note: string; text: string }
  | { seen: 'nothing'; note: string };

/** Describes a video or photo with the vision model. Overridable in tests. */
export type Describe = (
  request: { bytes: Uint8Array; mimeType: string; fileName: string; about: string; question?: string },
  signal?: AbortSignal
) => Promise<string>;

const DESCRIBE_SYSTEM = [
  'You describe a photo or video that staff of Pyre, a sauna and cold plunge business, attached to a shift note, task, lost and found item or procedure.',
  'Another assistant, who cannot see the file, will rely on your description to understand it, so be concrete and factual: what is shown, where, the condition of equipment, any damage, leaks, mess or hazard, readings on displays or gauges, labels, error codes and any text you can read, counts of items, and what changes over the course of a video.',
  'For a video, also give what people say (a short transcript of speech that matters) and sounds that matter (an alarm, a hiss, a rattle), with rough timestamps.',
  'When it shows something written or printed to be read (a count sheet, a log, a checklist, a form, a receipt, a packing slip, a whiteboard), copy it out in full instead of summing it up: the title, any date and name, the column headings, then every row in order, one per line, with each cell under its heading. Say which entries are handwritten, write "blank" for an empty cell, give crossed-out values as crossed out with what replaced them, and never skip rows or work out totals yourself. Mark any character you are not sure of as "unclear" with the possible readings.',
  'Do not guess at what you cannot see; say when something is unclear. Do not identify people by name or describe faces beyond what matters (for example "a staff member points at the valve"). Plain text, no preamble. Under 300 words, except that writing copied out takes as long as it takes.',
].join(' ');

export const gatewayDescribe: Describe = async (request, signal) => {
  const timeout = AbortSignal.timeout(DESCRIBE_TIMEOUT_MS);
  const result = await generateText({
    model: VISION_MODEL,
    system: DESCRIBE_SYSTEM,
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: [
              `File: ${request.fileName} (${request.mimeType}).`,
              `It is attached to: ${request.about}.`,
              request.question ? `The assistant especially wants to know: ${request.question}` : '',
            ]
              .filter(Boolean)
              .join('\n'),
          },
          { type: 'file', data: request.bytes, mediaType: baseMime(request.mimeType) },
        ],
      },
    ],
    maxOutputTokens: DESCRIBE_MAX_OUTPUT_TOKENS,
    abortSignal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  const text = result.text.trim();
  // A page cut off partway must not read as the whole page.
  return text && result.finishReason === 'length'
    ? `${text}\n\n(This account was cut short here; the file holds more.)`
    : text;
};

function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
}

/** One file, ready for the model to take in. */
export async function lookAt(
  file: MediaFile,
  bytes: Uint8Array,
  options: { question?: string; signal?: AbortSignal; describe?: Describe } = {}
): Promise<Look> {
  const mime = baseMime(file.mimeType);
  const plan = planLook(mime, bytes.byteLength);
  const label = `${file.fileName} (${mime}), attached to ${file.about}`;
  const describe = options.describe ?? gatewayDescribe;

  if (plan === 'image') {
    return { seen: 'image', mediaType: mime, note: `The photo ${label}:`, file: base64(bytes) };
  }

  if (plan === 'pdf') {
    let text = '';
    let pages = 0;
    try {
      const pdf = await pdfTextFrom(bytes, 1);
      text = pdf.text;
      pages = pdf.totalPages;
    } catch {
      return { seen: 'nothing', note: `${label} could not be opened as a PDF.` };
    }
    if (text.trim()) {
      const cut = text.length > PDF_TEXT_MAX_CHARS;
      return {
        seen: 'text',
        note: `The text of the PDF ${label}, ${pages} page${pages === 1 ? '' : 's'}${cut ? ' (cut short)' : ''}.`,
        text: cut ? `${text.slice(0, PDF_TEXT_MAX_CHARS)}\n…` : text,
      };
    }
    if (bytes.byteLength <= PDF_INLINE_MAX_BYTES) {
      return {
        seen: 'pdf',
        mediaType: 'application/pdf',
        note: `The PDF ${label} has no text layer (a scan or photo), so here it is to look at:`,
        file: base64(bytes),
      };
    }
    return { seen: 'nothing', note: `${label} is a scanned PDF too large to look at.` };
  }

  if (plan === 'describe') {
    const what = mime.startsWith('video/') ? 'video' : 'photo';
    try {
      const text = await describe(
        { bytes, mimeType: mime, fileName: file.fileName, about: file.about, question: options.question },
        options.signal
      );
      if (!text) return { seen: 'nothing', note: `The ${what} ${label} could not be described.` };
      return {
        seen: 'text',
        note: `You cannot watch this ${what} yourself, so a vision model watched it for you. Its description of ${label}:`,
        text,
      };
    } catch (error) {
      if (options.signal?.aborted) throw error;
      return { seen: 'nothing', note: `The ${what} ${label} could not be looked at just now.` };
    }
  }

  return {
    seen: 'nothing',
    note:
      bytes.byteLength > MEDIA_MAX_BYTES
        ? `${label} is too large to look at.`
        : `${label} is a kind of file that cannot be looked at here; only photos, videos and PDFs can.`,
  };
}

/** A look as the model receives it: the pixels as a content part, or text. */
export function lookModelOutput(output: unknown) {
  const look = (output as { look?: Look } | null)?.look;
  const header = JSON.stringify({ ...(output as Record<string, unknown>), look: undefined });
  if (!look) return { type: 'text' as const, value: header };
  if (look.seen === 'image' || look.seen === 'pdf') {
    return {
      type: 'content' as const,
      value: [
        { type: 'text' as const, text: `${header}\n${look.note}` },
        { type: 'file' as const, data: { type: 'data' as const, data: look.file }, mediaType: look.mediaType },
      ],
    };
  }
  if (look.seen === 'text') {
    return { type: 'text' as const, value: `${header}\n${look.note}\n\n${look.text}` };
  }
  return { type: 'text' as const, value: `${header}\n${look.note}` };
}

/** The bytes at a short-lived signed address, refused past the size cap. */
export async function fetchMediaBytes(url: string, signal?: AbortSignal): Promise<Uint8Array> {
  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const response = await fetch(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (!response.ok) throw new Error(`The file could not be fetched (HTTP ${response.status})`);
  const length = Number(response.headers.get('content-length'));
  if (Number.isFinite(length) && length > MEDIA_MAX_BYTES) {
    await response.body?.cancel();
    throw new Error('The file is too large to look at.');
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > MEDIA_MAX_BYTES) throw new Error('The file is too large to look at.');
  return bytes;
}
