// The Sources list Pyre Agent closes an answer with ("**Sources**" and a
// line per link), taken off the end of the answer: the chat draws it as a
// row of chips under the answer (AnswerSources), and the voice never reads
// it (lib/voice/speakable). Only a list made of links at the very end is
// taken; anything else after the heading leaves the answer as it was.
//
// The same goes for the links an answer ends on to what it just did ("[Open
// task](/admin/boards/…?card=…)", after creating a task or counting stock):
// a link on a line of its own at the end, or one after the last sentence,
// is taken off as a chip (`links`), so it is drawn beside the sources and
// never read out as "Open task".
// Pure; client-bundle-safe.

export interface AnswerSource {
  label: string;
  href: string;
}

/** "**Sources**", "Sources:", "## Sources", "**Sources:**", "Sources used". */
const HEADING_RE =
  /^[ \t]*(?:#{1,6}[ \t]+)?(?:\*\*|__)?(?:Sources?(?: used)?)(?:\*\*|__)?:?(?:\*\*|__)?[ \t]*$/gim;
const LINK_RE = /\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
/** A list line ("- [Title](url)", "1. [Title](url) — section"), or a bare link line. */
const ITEM_RE = /^[ \t]*(?:[-*+]|\d+[.)])?[ \t]*\[[^\]]+\]\([^)]+\)/;
/** The last line of an answer still being written: a list item or a link begun. */
const PARTIAL_RE = /^[ \t]*(?:(?:[-*+]|\d+[.)])(?:[ \t].*)?|\[.*)$/;

/** A chip's words: about the first 20 characters, cut at a word when one ends near there. */
export const SOURCE_LABEL_CHARS = 20;
export function shortSourceLabel(label: string): string {
  const text = label.replace(/\s+/g, ' ').trim();
  if (text.length <= SOURCE_LABEL_CHARS + 2) return text;
  const cut = text.lastIndexOf(' ', SOURCE_LABEL_CHARS);
  const end = cut >= SOURCE_LABEL_CHARS - 6 ? cut : SOURCE_LABEL_CHARS;
  return `${text.slice(0, end).replace(/[\s,.;:–—-]+$/, '')}…`;
}

/**
 * A line that is only links, with an arrow or a separator around them. Not
 * a list item: a list of links ("the overdue cards") is the answer itself.
 */
const LINKS_LINE_RE =
  /^[ \t]*(?:(?:→|->|➜|»|·|\||,|and)?[ \t]*\[[^\]]+\]\([^)\s]+(?:\s+"[^"]*")?\)[ \t]*)+[.!→]?[ \t]*$/;
/** Links after the last sentence of a line: "Done. [Open task](…)", "Added — [View it](…)". */
const TRAILING_LINKS_RE =
  /([.!?]|[ \t][—–→-])[ \t]*((?:(?:→|->|·|\|)?[ \t]*\[[^\]]+\]\([^)\s]+(?:\s+"[^"]*")?\)[ \t]*)+)[.!]?[ \t]*$/;

const LIST_ITEM_RE = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]/;
const SAYABLE = /[\p{L}\p{N}]/u;

function linksIn(text: string, into: AnswerSource[]): void {
  for (const link of text.matchAll(LINK_RE)) {
    const label = link[1].replace(/[*_`]/g, '').trim();
    const href = link[2].trim();
    if (label && href && !into.some((s) => s.href === href)) into.push({ label, href });
  }
}

/** The links the body ends on, taken off it, in writing order. */
function splitClosingLinks(body: string): { body: string; links: AnswerSource[] } {
  const lines = body.split('\n');
  const taken: string[] = [];
  while (lines.length > 0) {
    const last = lines[lines.length - 1] as string;
    if (last.trim() === '') {
      lines.pop();
      continue;
    }
    if (LINKS_LINE_RE.test(last)) {
      taken.unshift(last);
      lines.pop();
      continue;
    }
    // A list item keeps its link: it is one of several things listed.
    const trailing = LIST_ITEM_RE.test(last) ? null : TRAILING_LINKS_RE.exec(last);
    if (trailing?.[2] && SAYABLE.test(last.slice(0, trailing.index))) {
      taken.unshift(trailing[2]);
      const end = trailing.index + (trailing[1] as string).length;
      lines[lines.length - 1] = last
        .slice(0, end)
        .replace(/[ \t]*[—–→-]$/, '')
        .trimEnd();
    }
    break;
  }
  // An answer that is nothing but a link keeps it.
  if (taken.length === 0 || !SAYABLE.test(lines.join(' '))) return { body, links: [] };
  const links: AnswerSource[] = [];
  for (const line of taken) linksIn(line, links);
  return { body: lines.join('\n').replace(/\s+$/, ''), links };
}

export function splitSources(markdown: string): {
  body: string;
  sources: AnswerSource[];
  /** Links to what the answer just did, from its end: drawn as chips, never said. */
  links: AnswerSource[];
} {
  const listed = splitSourceList(markdown);
  const closing = splitClosingLinks(listed.body);
  return { body: closing.body, sources: listed.sources, links: closing.links };
}

function splitSourceList(markdown: string): { body: string; sources: AnswerSource[] } {
  let heading: RegExpExecArray | null = null;
  for (const match of markdown.matchAll(HEADING_RE)) heading = match as RegExpExecArray;
  if (!heading) return { body: markdown, sources: [] };
  const after = markdown.slice(heading.index + heading[0].length);
  const lines = after.split('\n').filter((line) => line.trim() !== '');
  const listed = lines.every(
    (line, index) => ITEM_RE.test(line) || (index === lines.length - 1 && PARTIAL_RE.test(line))
  );
  if (!listed) return { body: markdown, sources: [] };
  const sources: AnswerSource[] = [];
  for (const line of lines) linksIn(line, sources);
  return { body: markdown.slice(0, heading.index).replace(/\s+$/, ''), sources };
}
