// The answer while it is being written: each word wrapped in its own span, so
// the chat can fade a word in when it arrives (.ask-stream-word, styles/
// admin.css). A rehype plugin for SopMarkdown's `streaming` mode; code is
// left alone, since its whitespace is the content.
//
// The fade cannot simply start when a span mounts: the markdown is parsed
// again on every chunk and React may rebuild the elements, which would
// restart every word's fade and make the text flicker. So each word's
// arrival time is remembered by its position, and a word still fading is
// given a negative animation-delay equal to its age: wherever the element
// came from, the fade carries on from where it was. A word older than the
// fade is plain.

interface HastText {
  type: 'text';
  value: string;
}
interface HastElement {
  type: 'element';
  tagName: string;
  properties?: Record<string, unknown>;
  children: HastNode[];
}
interface HastOther {
  type: string;
  children?: HastNode[];
}
type HastNode = HastText | HastElement | HastOther;

const SKIP = new Set(['code', 'pre']);
export const STREAM_WORD_CLASS = 'ask-stream-word';
/** How long a word takes to fade in; the keyframes in admin.css run this long. */
export const STREAM_FADE_MS = 400;

/** When each word (by its position in the text) first appeared, and the time now. */
export interface StreamClock {
  arrivals: number[];
  now: number;
}

function wordSpan(value: string, index: number, clock: StreamClock): HastElement {
  const arrived = clock.arrivals[index] ?? clock.now;
  clock.arrivals[index] = arrived;
  const age = Math.max(0, Math.round(clock.now - arrived));
  return {
    type: 'element',
    tagName: 'span',
    properties:
      age < STREAM_FADE_MS
        ? { className: [STREAM_WORD_CLASS], style: `animation-delay:-${age}ms` }
        : {},
    children: [{ type: 'text', value }],
  };
}

function wrap(node: HastNode, clock: StreamClock, count: { n: number }): void {
  if (!('children' in node) || !node.children) return;
  if (node.type === 'element' && SKIP.has((node as HastElement).tagName)) return;
  const next: HastNode[] = [];
  for (const child of node.children) {
    if (child.type !== 'text') {
      wrap(child, clock, count);
      next.push(child);
      continue;
    }
    const value = (child as HastText).value;
    const lead = value.match(/^\s+/)?.[0];
    if (lead) next.push({ type: 'text', value: lead });
    for (const word of value.slice(lead?.length ?? 0).match(/\S+\s*/g) ?? []) {
      next.push(wordSpan(word, count.n++, clock));
    }
  }
  node.children = next;
}

/** The rehype plugin: `[rehypeStreamWords, clock]`. */
export function rehypeStreamWords(clock: StreamClock) {
  return (tree: unknown) => wrap(tree as HastNode, clock, { n: 0 });
}
