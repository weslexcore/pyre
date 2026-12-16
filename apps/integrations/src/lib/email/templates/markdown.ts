// Values filled into Markdown (a paragraph, a list item, a sign-off) must
// read as written: a staff note with "**" stays two asterisks, a name can't
// open a link, and an email address or a URL isn't turned into a link of its
// own (the code templates never linked them; GFM would, and escaping doesn't
// stop it — autolinks are found after escapes are read). So a value never
// meets the Markdown parser: fillContent puts a placeholder in its place
// (PYREFILL0X, which Markdown reads as a plain word), and after
// parsing, restoreFills swaps each one back into the text and the link and
// image addresses. [schedule board]({{scheduleUrl}}) still links to the
// address as given.

// Letters and digits only: Markdown reads them as a word, and a link address
// keeps them as they are (other characters there are percent-encoded).
const OPEN = 'PYREFILL';
const CLOSE = 'X';
const PLACEHOLDER_RE = /PYREFILL(\d+)X/g;

/** A placeholder for each value, and the values to put back. */
export function markdownFills(): { hold: (value: string) => string; values: string[] } {
  const values: string[] = [];
  return {
    values,
    hold: (value) => {
      values.push(value);
      return `${OPEN}${values.length - 1}${CLOSE}`;
    },
  };
}

function restore(text: string, values: readonly string[]): string {
  return text.replace(PLACEHOLDER_RE, (whole, i: string) => values[Number(i)] ?? whole);
}

type HastNode = {
  type: string;
  value?: unknown;
  properties?: Record<string, unknown>;
  children?: HastNode[];
};

/** A rehype plugin: each placeholder back to its value, in text and in attributes. */
export function restoreFills(values: readonly string[]) {
  const walk = (node: HastNode) => {
    if (node.type === 'text' && typeof node.value === 'string') {
      node.value = restore(node.value, values);
    }
    if (node.properties) {
      for (const [key, value] of Object.entries(node.properties)) {
        if (typeof value === 'string') node.properties[key] = restore(value, values);
      }
    }
    for (const child of node.children ?? []) walk(child);
  };
  return () => (tree: HastNode) => walk(tree);
}
