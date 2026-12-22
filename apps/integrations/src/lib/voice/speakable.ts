// An answer as something to say aloud. Answers are markdown written to be
// read: links, tables, code, headings. Read out as they are they would be
// noise, so the markup comes off, what cannot be said is left on screen, and
// the rest goes to the voice in pieces — a short first one, so it starts
// talking quickly, and a limit after which it says the rest is on screen.
//
// An answer still being written is said as it comes (speechFeed): each
// sentence is handed over once it is certainly whole, and the voice groups
// whatever has gathered by the time it wants more (speechGroup).
// Pure; client-bundle-safe.

import { splitSources } from '@/lib/knowledge/answer-sources';
import { MAX_SPEECH_TEXT } from './limits';

/** The first piece is short so the voice starts soon; the others are a few sentences. */
const FIRST_PIECE = 220;
const PIECE = 600;
/** A spoken reply stops about here. A long answer is for reading. */
const MAX_SPOKEN = 2_400;
const REST_ON_SCREEN = 'The rest is on screen.';

/** Markdown as plain sentences. */
export function toSpeech(markdown: string): string {
  // The Sources list, and links to what was just done, are shown as chips, never said.
  const { body } = splitSources(markdown);
  return (
    body
      // Code and tables are for the eye.
      .replace(/```[\s\S]*?(```|$)/g, ' ')
      .replace(/^\s*\|.*\|\s*$/gm, ' ')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      // A link that only says where to go ("Open task", "View it") is a
      // button on screen, not words to hear.
      .replace(/\[\s*(?:open|view|go to)\b[^\]]*\]\([^)]*\)/gi, ' ')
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
  // A full stop inside a word or a number (7.4, pyresauna.com) does not end one.
  const parts = text.match(/(?:[^.!?]|[.!?](?!\s|$))+(?:[.!?]+(?=\s|$)|$)/g) ?? [];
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

/** Markup an unfinished answer has opened and not yet closed: not to be read out. */
const LOOSE_MARKUP = /\*\*|__|~~|`/g;
/** A sentence with none of these has nothing in it to say. */
const SAYABLE = /[\p{L}\p{N}]/u;

/** Takes an answer as far as it has been written, and gives the sentences that are new and whole. */
export interface SpeechFeed {
  /**
   * The text so far of the block being written. With `whole` the block is
   * finished: its last sentence goes too, and the next call starts another
   * block (an assistant may write a line, do some work, then write on).
   */
  take(markdown: string, whole: boolean): string[];
}

/**
 * An answer said while it is being written. The last sentence of unfinished
 * text is held back, since it may not be over ("It is 7." before "4"), so
 * what is given never changes as the text grows. Past the spoken limit it
 * says the rest is on screen, once, and then nothing.
 */
export function speechFeed(): SpeechFeed {
  const limit = Math.min(PIECE, MAX_SPEECH_TEXT);
  let taken = 0;
  let spoken = 0;
  let cut = false;
  return {
    take(markdown, whole) {
      const all = sentences(toSpeech(markdown), limit);
      const ready = whole ? all.length : Math.max(0, all.length - 1);
      const fresh = all.slice(taken, ready);
      taken = whole ? 0 : Math.max(taken, ready);
      const out: string[] = [];
      for (const raw of fresh) {
        if (cut) break;
        const sentence = raw.replace(LOOSE_MARKUP, '').trim();
        if (!SAYABLE.test(sentence)) continue;
        if (spoken + sentence.length > MAX_SPOKEN && spoken > 0) {
          cut = true;
          out.push(REST_ON_SCREEN);
          break;
        }
        spoken += sentence.length;
        out.push(sentence);
      }
      return out;
    },
  };
}

/**
 * The next thing to say from what is waiting: as many from the front of
 * `waiting` as fit one request (a smaller one to start with), taken out of it.
 * Always at least one, when there is one.
 */
export function speechGroup(waiting: string[], first: boolean): string {
  const room = first ? FIRST_PIECE : Math.min(PIECE, MAX_SPEECH_TEXT);
  let group = waiting.shift() ?? '';
  while (waiting.length > 0 && group.length + 1 + (waiting[0] as string).length <= room) {
    group = `${group} ${waiting.shift()}`;
  }
  return group;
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
