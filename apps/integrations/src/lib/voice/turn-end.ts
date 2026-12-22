// How long a pause ends a spoken turn, going by the words. The turn detector
// (turn-detector.ts) only hears levels, and one length of silence cannot suit
// both "When was the left tub last shocked?" and "So the left tub, and". When
// the person pauses, the chat has the turn written down as far as it goes
// (useVoiceChat) and asks here: words that read as finished end the turn
// sooner, words left hanging are given longer to go on. Pure.

/** A pause this long ends a turn whose words read as finished. */
export const FINISHED_PAUSE_MS = 450;
/** Words left hanging are waited on this long. */
export const UNFINISHED_PAUSE_MS = 1_400;

/** A turn does not end on one of these: there is more coming. */
const HANGING = new Set([
  'a',
  'also',
  'an',
  'and',
  'as',
  'because',
  'but',
  'er',
  'if',
  'my',
  'of',
  'or',
  'our',
  'plus',
  'so',
  'than',
  'the',
  'their',
  'then',
  'uh',
  'um',
  'when',
  'which',
  'while',
]);
/** Nor on one of these, except as a question: "Who am I on with?" is finished. */
const HANGING_UNLESS_ASKED = new Set([
  'about',
  'are',
  'at',
  'for',
  'from',
  'in',
  'is',
  'like',
  'on',
  'that',
  'to',
  'was',
  'with',
]);

/**
 * The quiet that should end a turn with these words so far, or null when the
 * words do not say (the detector's own length stands).
 *
 * A transcript is given a full stop whether or not the person was done, so
 * the last word is looked at first: "When was the." is not finished.
 */
export function pauseFor(words: string): number | null {
  const text = words.trim();
  if (!text) return null;
  if (/(?:\.{2,}|…|[,;:–—-])$/.test(text)) return UNFINISHED_PAUSE_MS;
  const last = text.match(/([\p{L}\p{N}']+)[^\p{L}\p{N}]*$/u)?.[1]?.toLowerCase();
  if (!last || HANGING.has(last)) return UNFINISHED_PAUSE_MS;
  const asked = /\?["')\]]*$/.test(text);
  if (HANGING_UNLESS_ASKED.has(last) && !asked) return UNFINISHED_PAUSE_MS;
  return /[.!?]["')\]]*$/.test(text) ? FINISHED_PAUSE_MS : null;
}
