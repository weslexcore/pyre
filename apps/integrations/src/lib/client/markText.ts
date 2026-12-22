// A link that points at words on a page: /admin/schedule/timesheet?mark=Sam+Rivera
// scrolls to the first place those words appear and highlights them. It is
// how Pyre Agent points at "the thing I mean" on a page that has no address
// of its own for it (a row of a table, a step of an SOP, a section heading),
// and it works on any admin page: AdminLayout runs it after every page load.
//
// The words are found in the page's rendered text, across inline elements
// (a bold word inside a sentence), ignoring case and runs of whitespace.
// Pages draw their data after they load, so the search keeps watching the
// page for a while and marks the words when they arrive. The highlight is a
// CSS custom highlight (::highlight(pyre-mark) in admin.css): it paints over
// the text without touching the DOM, so React never sees it. Where the
// browser has none, the words are still scrolled to.
//
// Client-only; the pure half (marksOf, locate) is what the tests cover.

export const MARK_PARAM = 'mark';
const HIGHLIGHT_NAME = 'pyre-mark';
const MAX_MARKS = 3;
const MIN_LENGTH = 2;
const MAX_LENGTH = 200;
/** How long a page is watched for the words to show up. */
const WATCH_MS = 10_000;

/** One character as the search compares it: lowercased, with typographic quotes made plain. */
function fold(char: string): string {
  if (char === '\u{2018}' || char === '\u{2019}') return "'";
  if (char === '\u{201c}' || char === '\u{201d}') return '"';
  const lower = char.toLowerCase();
  return lower.length === 1 ? lower : char;
}

/**
 * The words as they are searched for: markdown's emphasis marks dropped (the
 * agent quotes from a document's source, the page shows it rendered), case
 * folded, whitespace collapsed.
 */
export function normalizeMark(text: string): string {
  return [...text.replace(/[*`]|~~/g, '')].map(fold).join('').replace(/\s+/g, ' ').trim();
}

/** The words a page address asks to have marked (its ?mark= values), at most three. */
export function marksOf(search: string): string[] {
  const marks: string[] = [];
  for (const raw of new URLSearchParams(search).getAll(MARK_PARAM)) {
    const mark = raw.replace(/\s+/g, ' ').trim().slice(0, MAX_LENGTH);
    if (normalizeMark(mark).length < MIN_LENGTH || marks.includes(mark)) continue;
    marks.push(mark);
    if (marks.length === MAX_MARKS) break;
  }
  return marks;
}

export interface TextSpan {
  /** Index into the texts given, and the offset in that text. */
  start: { node: number; offset: number };
  /** The offset just past the last character. */
  end: { node: number; offset: number };
}

/**
 * Where `phrase` first appears in a run of text nodes read end to end, or
 * null. Whitespace is compared collapsed, so a line break in the page's
 * markup is a space, and the span maps back to real offsets.
 */
export function locate(texts: readonly string[], phrase: string): TextSpan | null {
  const needle = normalizeMark(phrase);
  if (needle.length < MIN_LENGTH) return null;
  let hay = '';
  const nodes: number[] = [];
  const offsets: number[] = [];
  texts.forEach((text, node) => {
    for (let offset = 0; offset < text.length; offset++) {
      const char = text[offset] as string;
      if (/\s/.test(char)) {
        if (hay.endsWith(' ')) continue;
        hay += ' ';
      } else {
        hay += fold(char);
      }
      nodes.push(node);
      offsets.push(offset);
    }
  });
  const at = hay.indexOf(needle);
  if (at < 0) return null;
  const last = at + needle.length - 1;
  return {
    start: { node: nodes[at] as number, offset: offsets[at] as number },
    end: { node: nodes[last] as number, offset: (offsets[last] as number) + 1 },
  };
}

/** The text a person can read under `root`: not scripts, form fields, or the agent's own chat. */
function readableText(root: Element): Text[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (
        !parent ||
        parent.closest('script, style, noscript, textarea, [hidden], #pyre-agent-dock')
      ) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const found: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) found.push(node as Text);
  return found;
}

function findRange(root: Element, phrase: string): Range | null {
  const nodes = readableText(root);
  const span = locate(
    nodes.map((node) => node.data),
    phrase
  );
  if (!span) return null;
  const range = document.createRange();
  range.setStart(nodes[span.start.node] as Text, span.start.offset);
  range.setEnd(nodes[span.end.node] as Text, span.end.offset);
  return range;
}

/** Every range marked right now, across callers (the page, and an SOP opened over it). */
const live = new Set<Range>();

interface HighlightRegistry {
  set(name: string, highlight: unknown): void;
  delete(name: string): void;
}

function paint(): void {
  const registry = (globalThis.CSS as unknown as { highlights?: HighlightRegistry } | undefined)
    ?.highlights;
  const HighlightCtor = (
    globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown }
  ).Highlight;
  if (!registry || !HighlightCtor) return;
  if (live.size === 0) registry.delete(HIGHLIGHT_NAME);
  else registry.set(HIGHLIGHT_NAME, new HighlightCtor(...live));
}

function bringIntoView(range: Range): void {
  const smooth = window.matchMedia('(prefers-reduced-motion: no-preference)').matches;
  range.startContainer.parentElement?.scrollIntoView({
    block: 'center',
    behavior: smooth ? 'smooth' : 'auto',
  });
}

/**
 * Mark `phrases` under `root`, scrolling to the first one found, and keep
 * looking for a while for words the page has not drawn yet (or has redrawn).
 * Returns the undo: the highlight goes and the watching stops.
 */
export function markIn(root: Element, phrases: readonly string[]): () => void {
  const found = new Map<string, Range>();
  let scrolled = false;
  const scan = () => {
    for (const phrase of phrases) {
      const current = found.get(phrase);
      if (current?.startContainer.isConnected && !current.collapsed) continue;
      if (current) live.delete(current);
      found.delete(phrase);
      const range = findRange(root, phrase);
      if (!range) continue;
      found.set(phrase, range);
      live.add(range);
      if (!scrolled) {
        scrolled = true;
        bringIntoView(range);
      }
    }
    paint();
  };
  scan();
  let queued: number | null = null;
  const observer = new MutationObserver(() => {
    if (queued !== null) return;
    queued = window.setTimeout(() => {
      queued = null;
      scan();
    }, 100);
  });
  observer.observe(root, { childList: true, subtree: true, characterData: true });
  const stopWatching = window.setTimeout(() => observer.disconnect(), WATCH_MS);
  return () => {
    observer.disconnect();
    window.clearTimeout(stopWatching);
    if (queued !== null) window.clearTimeout(queued);
    for (const range of found.values()) live.delete(range);
    paint();
  };
}
