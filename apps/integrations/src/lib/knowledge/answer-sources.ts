// The Sources list Pyre Agent closes an answer with ("**Sources**" and a
// line per link), taken off the end of the answer: the chat draws it as a
// row of chips under the answer (AnswerSources), and the voice never reads
// it (lib/voice/speakable). Only a list made of links at the very end is
// taken; anything else after the heading leaves the answer as it was.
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

export function splitSources(markdown: string): { body: string; sources: AnswerSource[] } {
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
  for (const line of lines) {
    for (const link of line.matchAll(LINK_RE)) {
      const label = link[1].replace(/[*_`]/g, '').trim();
      const href = link[2].trim();
      if (label && href && !sources.some((s) => s.href === href)) sources.push({ label, href });
    }
  }
  return { body: markdown.slice(0, heading.index).replace(/\s+$/, ''), sources };
}
