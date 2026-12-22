// Templates for newsletters and journey emails, as Pyre Agent proposes them on
// /admin/email-templates: a new one, a change to one someone made (its name,
// words or description), and the description on any card. Checked against the
// live template and the asker's access, and stored as the calls the page's own
// routes take. None of it sends or changes an email in use: starting from a
// template copies it. The words of the emails the app sends are suggestions
// instead (email_template.edit), since those do go out. Server-only.

import { toPlainText } from '@react-email/components';
import type { SupabaseClient } from '@supabase/supabase-js';
import { canViewPage, type PageAccess } from '@/components/admin/adminTools';
import { isHtml } from '@/lib/email/custom-html';
import { hasEventBlocks } from '@/lib/email/events/fill';
import { contentTokens, isEventFieldKey } from '@/lib/email/journeys/merge-fields';
import { type BlockContent, blockContentSchema } from '@/lib/email/journeys/schema';
import { isPlain } from '@/lib/email/plain-text';
import { TEMPLATE_SHELF } from '@/lib/email/sections';
import { isBuiltInKey, loadArrangement, readDescription } from '@/lib/email/templates/list';
import { STARTER_NAME_MAX } from '@/lib/email/templates/starters';
import { templateDocText } from '@/lib/email/templates/text';
import type { ApplyStep } from './types';

const TEMPLATES_API = '/api/admin/email-templates';
const STARTERS_API = '/api/admin/email-starters';
/** Takes the template as ?id=; the apply route hands it to the page's /[id] route. */
export const STARTER_API = `${STARTERS_API}/[id]`;

export const TEMPLATE_CREATE_STEPS: ReadonlySet<string> = new Set([`POST ${STARTERS_API}`]);
export const TEMPLATE_CHANGE_STEPS: ReadonlySet<string> = new Set([
  `PATCH ${STARTER_API}`,
  `PATCH ${TEMPLATES_API}`,
]);

/** Opens the template's drawer on the page. */
export const templateCardHref = (id: string) => `${TEMPLATE_SHELF.page}#${id}`;

const PLAIN = 'Plain text, with no design';
const MAX_LINES = 40;
const MAX_LINE = 300;

type Checked =
  | {
      ok: true;
      proposal: {
        summary: string;
        details: string[];
        steps: ApplyStep[];
        target?: { label: string; href: string };
      };
    }
  | { ok: false; error: string };

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

const NO_PAGE = 'This person does not hold the Email Templates page, so they cannot change it';

function checkName(value: unknown): { ok: true; name: string } | { ok: false; error: string } {
  const name = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  return name && name.length <= STARTER_NAME_MAX
    ? { ok: true, name }
    : fail(`name must be 1–${STARTER_NAME_MAX} characters`);
}

function checkContent(
  value: unknown
): { ok: true; content: BlockContent } | { ok: false; error: string } {
  const parsed = blockContentSchema.safeParse(value);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .slice(0, 8)
      .map((issue) => [issue.path.map(String).join('.'), issue.message].filter(Boolean).join(': '));
    return fail(`content is not valid: ${issues.join('; ')}`);
  }
  if (isHtml(parsed.data) && !parsed.data.html?.trim()) {
    return fail('content.html is required when format is "html"');
  }
  const hasEvent = hasEventBlocks(parsed.data);
  const other = contentTokens(parsed.data).find(
    ({ key }) => key !== 'firstName' && !(hasEvent && isEventFieldKey(key))
  );
  if (other) {
    return fail(
      `{{${other.key}}} can't be used: a template fills in only {{firstName|there}}, the one field newsletters and journeys share, and the {{event...}} fields when it has an event block`
    );
  }
  return { ok: true, content: parsed.data };
}

function linesOf(content: BlockContent): string[] {
  const { subject, preview, ...rest } = content;
  if (isHtml(content)) {
    return [
      `Subject: ${subject}`,
      `Preview: ${preview}`,
      'Custom HTML, in place of blocks',
      ...(hasEventBlocks(content) ? ['Its {{event...}} fields come from an event'] : []),
      ...toPlainText(content.html ?? '').split('\n'),
    ].filter((line) => line.trim());
  }
  return templateDocText({
    subject,
    preheader: preview,
    content: rest,
  } as Parameters<typeof templateDocText>[0])
    .split('\n')
    .filter((line) => line.trim())
    .map((line) =>
      isPlain(content) && line === `Background: ${content.background}` ? PLAIN : line
    )
    .filter((line) => !(isPlain(content) && line === `Preview: ${preview}`));
}

function shown(lines: string[]): string[] {
  const cut = lines
    .slice(0, MAX_LINES)
    .map((line) => (line.length > MAX_LINE ? `${line.slice(0, MAX_LINE - 1)}…` : line));
  return lines.length > MAX_LINES ? [...cut, `and ${lines.length - MAX_LINES} more lines`] : cut;
}

/** What a rewrite takes out and puts in, line by line. */
function rewritten(before: BlockContent, after: BlockContent): string[] {
  const was = linesOf(before);
  const is = linesOf(after);
  const changes = [
    ...was.filter((line) => !is.includes(line)).map((line) => `Remove: ${line}`),
    ...is.filter((line) => !was.includes(line)).map((line) => `Add: ${line}`),
  ];
  return changes.length > 0 ? shown(changes) : ['Change its layout or pictures; the words stay'];
}

/** { name, content, description? } */
export async function checkTemplateCreate(
  _db: SupabaseClient,
  access: PageAccess,
  input: Record<string, unknown>
): Promise<Checked> {
  if (!canViewPage(access, TEMPLATE_SHELF.page)) return fail(NO_PAGE);
  const named = checkName(input.name);
  if (!named.ok) return named;
  const written = checkContent(input.content);
  if (!written.ok) return written;
  const described = readDescription(input.description ?? '');
  if (!described.ok) return described;
  const { name } = named;
  const { content } = written;
  const { description } = described;
  return {
    ok: true,
    proposal: {
      summary: `New email template: ${name}`,
      details: [
        ...(description ? [`Description: ${description}`] : []),
        ...shown(linesOf(content)),
      ],
      steps: [
        {
          method: 'POST',
          path: STARTERS_API,
          body: { name, content, ...(description ? { description } : {}) },
        },
      ],
    },
  };
}

/** { template: id or key, name?, content? with baseUpdatedAt, description? } */
export async function checkTemplateChange(
  db: SupabaseClient,
  access: PageAccess,
  input: Record<string, unknown>
): Promise<Checked> {
  if (!canViewPage(access, TEMPLATE_SHELF.page)) return fail(NO_PAGE);
  const id = typeof input.template === 'string' ? input.template.trim() : '';
  const { starters, templates } = await loadArrangement(db);
  const listed = templates.find((template) => template.id === id);
  if (!listed) return fail(`No template "${id}"; use an id or key from get_email_templates`);
  const rewrites = input.name !== undefined || input.content !== undefined;
  if (rewrites && isBuiltInKey(id)) {
    return fail(
      `"${listed.name}" is an email the app sends: only its description changes here. Suggest new words with suggest_template_edit`
    );
  }

  const steps: ApplyStep[] = [];
  const details: string[] = [];
  let { name } = listed;
  const starter = starters.find((s) => s.id === id);
  if (rewrites && starter) {
    let { content } = starter;
    if (input.name !== undefined) {
      const named = checkName(input.name);
      if (!named.ok) return named;
      name = named.name;
      if (name !== starter.name) details.push(`Rename "${starter.name}" to "${name}"`);
    }
    if (input.content !== undefined) {
      if (input.baseUpdatedAt !== starter.updatedAt) {
        return fail(
          'baseUpdatedAt must be the updatedAt get_email_templates returned; the template may have changed since. Read it again and redo the change on what it says now'
        );
      }
      const written = checkContent(input.content);
      if (!written.ok) return written;
      if (JSON.stringify(written.content) !== JSON.stringify(starter.content)) {
        content = written.content;
        details.push(...rewritten(starter.content, content));
      }
    }
    if (details.length > 0) {
      steps.push({
        method: 'PATCH',
        path: STARTER_API,
        query: { id },
        body: { name, content, baseUpdatedAt: starter.updatedAt },
      });
    }
  }
  if (input.description !== undefined) {
    const described = readDescription(input.description);
    if (!described.ok) return described;
    if (described.description !== listed.description) {
      details.push(
        described.description
          ? `Description: ${described.description}`
          : 'Clear the description written for it'
      );
      steps.push({
        method: 'PATCH',
        path: TEMPLATES_API,
        body: { id, description: described.description },
      });
    }
  }
  if (steps.length === 0) {
    return fail('That would not change anything: give a new name, content or description');
  }
  return {
    ok: true,
    proposal: {
      summary: `Change the email template ${listed.name}`,
      details,
      steps,
      target: { label: name, href: templateCardHref(id) },
    },
  };
}
