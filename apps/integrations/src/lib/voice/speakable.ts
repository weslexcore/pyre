// An answer as something to say aloud. Answers are markdown written to be
// read: links, tables, code, headings. Read out as they are they would be
// noise, so the markup comes off, what cannot be said is left on screen, and
// the rest goes to the voice in pieces — a short first one, so it starts
// talking quickly, and a limit after which it says the rest is on screen.
// Pure; client-bundle-safe.

import { MAX_SPEECH_TEXT } from './limits';

/** The first piece is short so the voice starts soon; the others are a few sentences. */
const FIRST_PIECE = 220;
const PIECE = 600;
/** A spoken reply stops about here. A long answer is for reading. */
const MAX_SPOKEN = 2_400;
const REST_ON_SCREEN = 'The rest is on screen.';

/** Markdown as plain sentences. */
export function toSpeech(markdown: string): string {
  return (
    markdown
      // Code and tables are for the eye.
      .replace(/```[\s\S]*?(```|$)/g, ' ')
      .replace(/^\s*\|.*\|\s*$/gm, ' ')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      // A link is its words; a bare address is not worth reading out.
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/`([^`]*)`/g, '$1')
      // Headings and list items become sentences of their own.
      .replace(/^\s{0,3}#{1,6}\s+(.*?)\s*$/gm, '$1.')
      .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*?)\s*$/gm, '$1.')
      .replace(/^\s*>\s?/gm, '')
      .replace(/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/gm, ' ')
      .replace(/(\*\*|__|~~)(.*?)\1/g, '$2')
      .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s).,;:!?]|$)/g, '$1$2')
      .replace(/\s*\n\s*/g, ' ')
      .replace(/([.!?:;,])\.(?=\s|$)/g, '$1')
      .replace(/\s{2,}/g, ' ')
      .trim()
  );
}

/** Text as sentences, a sentence longer than `limit` cut at a space. */
function sentences(text: string, limit: number): string[] {
  const parts = text.match(/[^.!?]+(?:[.!?]+(?=\s|$)|$)/g) ?? [];
  return parts.flatMap((raw) => {
    let rest = raw.trim();
    const out: string[] = [];
    while (rest.length > limit) {
      const cut = rest.lastIndexOf(' ', limit);
      const at = cut > limit / 2 ? cut : limit;
      out.push(rest.slice(0, at).trim());
      rest = rest.slice(at).trim();
    }
    if (rest) out.push(rest);
    return out;
  });
}

/**
 * An answer as the pieces to say, in order: whole sentences grouped up to a
 * size, the first group smaller. Empty when there is nothing sayable in it.
 */
export function speechPieces(markdown: string): string[] {
  const limit = Math.min(PIECE, MAX_SPEECH_TEXT);
  const pieces: string[] = [];
  let current = '';
  let spoken = 0;
  let cut = false;
  for (const sentence of sentences(toSpeech(markdown), limit)) {
    if (spoken + sentence.length > MAX_SPOKEN && spoken > 0) {
      cut = true;
      break;
    }
    spoken += sentence.length;
    const room = pieces.length === 0 ? FIRST_PIECE : limit;
    if (current && current.length + 1 + sentence.length > room) {
      pieces.push(current);
      current = sentence;
    } else {
      current = current ? `${current} ${sentence}` : sentence;
    }
  }
  if (current) pieces.push(current);
  if (cut) pieces.push(REST_ON_SCREEN);
  return pieces;
}
