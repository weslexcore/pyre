// {{#if field}}...{{else}}...{{/if}} in the words of a template moved out of
// code (lib/email/templates): the part that shows depends on the send. A
// field counts as set when it has a value other than "0", so a count of zero
// reads as unset ("{{#if otherRecipientCount}}We sent this to...{{/if}}").
// Conditions nest; {{else}} is optional. Expanded before the {{field}} tokens
// are filled (./render). Pure: shared by the editor's checks and the send.

type Node = string | { field: string; whenSet: Node[]; otherwise: Node[] };

const TAG_RE = /\{\{\s*(?:#if\s+([a-zA-Z]+)|(else)|(\/if))\s*\}\}/g;

/** Whether a filled-in value counts as set for {{#if}}. */
export function isSetValue(value: string | undefined): boolean {
  const v = value?.trim() ?? '';
  return v !== '' && v !== '0';
}

type Parsed = { ok: true; nodes: Node[] } | { ok: false; error: string };

function parse(text: string): Parsed {
  const root: Node[] = [];
  const stack: { field: string; whenSet: Node[]; otherwise: Node[]; inElse: boolean }[] = [];
  const target = () => {
    const top = stack[stack.length - 1];
    return top ? (top.inElse ? top.otherwise : top.whenSet) : root;
  };
  let last = 0;
  for (const m of text.matchAll(TAG_RE)) {
    const index = m.index ?? 0;
    if (index > last) target().push(text.slice(last, index));
    last = index + m[0].length;
    if (m[1]) {
      stack.push({ field: m[1], whenSet: [], otherwise: [], inElse: false });
    } else if (m[2]) {
      const top = stack[stack.length - 1];
      if (!top) return { ok: false, error: '{{else}} without an {{#if}} before it' };
      if (top.inElse) return { ok: false, error: `two {{else}} in one {{#if ${top.field}}}` };
      top.inElse = true;
    } else {
      const top = stack.pop();
      if (!top) return { ok: false, error: '{{/if}} without an {{#if}} before it' };
      target().push({ field: top.field, whenSet: top.whenSet, otherwise: top.otherwise });
    }
  }
  if (stack.length > 0) {
    return {
      ok: false,
      error: `{{#if ${stack[stack.length - 1].field}}} is never closed with {{/if}}`,
    };
  }
  if (last < text.length) root.push(text.slice(last));
  return { ok: true, nodes: root };
}

function renderNodes(nodes: Node[], isSet: (field: string) => boolean): string {
  return nodes
    .map((node) =>
      typeof node === 'string'
        ? node
        : renderNodes(isSet(node.field) ? node.whenSet : node.otherwise, isSet)
    )
    .join('');
}

function collect(nodes: Node[], out: Set<string>): void {
  for (const node of nodes) {
    if (typeof node === 'string') continue;
    out.add(node.field);
    collect(node.whenSet, out);
    collect(node.otherwise, out);
  }
}

/** The string without its {{#if}}, {{else}} and {{/if}} tags (to read its {{field}} tokens). */
export function withoutConditionTags(text: string): string {
  return text.replace(TAG_RE, '');
}

/** What is wrong with the conditions in a string, or null. */
export function conditionalError(text: string): string | null {
  const parsed = parse(text);
  return parsed.ok ? null : parsed.error;
}

/** The fields the conditions in a string test. Empty when it doesn't parse. */
export function conditionFields(text: string): string[] {
  const parsed = parse(text);
  if (!parsed.ok) return [];
  const out = new Set<string>();
  collect(parsed.nodes, out);
  return [...out];
}

/** The string with each condition replaced by the side that applies. Throws when it doesn't parse. */
export function expandConditionals(text: string, isSet: (field: string) => boolean): string {
  if (!text.includes('{{')) return text;
  const parsed = parse(text);
  if (!parsed.ok) throw new Error(parsed.error);
  return renderNodes(parsed.nodes, isSet);
}
