// What Pyre Agent reads of /admin/email-templates, on behalf of the person in
// the conversation: every email the app can send (the React Email registry),
// whether each is live or gated to the whitelist, and one template rendered
// with its sample props as subject and plain text — what it says, for a
// question like "what does the partner verification email say?". For the
// emails whose words are in the database (lib/email/templates), it also
// returns the stored words, their revision, and the fields and sections they
// can use: what a suggest_template_edit is made from. The templates people
// made to start newsletters and journey emails from are read here too, whole,
// and the page's arrangement: what the propose_template tools change.
//
// Gated like the page: /admin/email-templates. The whitelist's addresses are
// never read out, only whether a template is live. The emails left in code
// are a developer's job (a board card); journey emails and the newsletter are
// written on their own pages. Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import { type ComponentType, createElement } from 'react';
import { canViewPage, type PageAccess } from '@/components/admin/adminTools';
import { EMAIL_PREVIEW_PROPS } from '@/emails/preview-props';
import { EMAIL_TEMPLATES } from '@/emails/registry';
import { renderText } from '@/emails/render-text';
import type { EmailTemplateKey } from '@/emails/types';
import { getEmailGate } from '@/lib/email/dev-mode';
import {
  isEditableTemplateKey,
  TEMPLATE_CATALOG,
  TEMPLATE_GROUP_LABELS,
  templateHref,
} from '@/lib/email/templates/catalog';
import { loadArrangement } from '@/lib/email/templates/list';
import { buildTemplateEmail } from '@/lib/email/templates/render';
import { loadTemplateDoc, type TemplateRecord } from '@/lib/email/templates/store';
import { templateCardHref } from '../email-templates';
import type { AgentRead, AgentReader, ReadError } from './types';

export const EMAIL_TEMPLATES_HREF = '/admin/email-templates';
const TEXT_CAP = 6000;

/** Templates whose words are written on a dashboard page, not in code. */
export const WRITTEN_ON: Partial<Record<EmailTemplateKey, string>> = {
  journey: 'each step of a journey, on /admin/journeys',
  newsletter: 'each issue, on /admin/newsletters',
  'pyre-agent-email': 'each email Pyre Agent sends the team',
  'pyre-agent-reply': 'each answer Pyre Agent emails back to someone who emailed it',
  'admin-message': 'each message, on /admin/messages',
  'task-reminder': "each task's reminder: the card's title is the reminder",
};

export function canReadEmailTemplates(access: PageAccess): boolean {
  return canViewPage(access, EMAIL_TEMPLATES_HREF);
}

export function isTemplateKey(key: string): key is EmailTemplateKey {
  return (Object.keys(EMAIL_TEMPLATES) as string[]).includes(key);
}

/** Where a template's words live, for the list and the single read. */
function wordsOf(key: EmailTemplateKey) {
  if (isEditableTemplateKey(key)) {
    const meta = TEMPLATE_CATALOG[key];
    return {
      label: meta.label,
      group: TEMPLATE_GROUP_LABELS[meta.group],
      wordsIn: 'database',
      editable: true,
    };
  }
  return WRITTEN_ON[key] ? { wordsWrittenOn: WRITTEN_ON[key] } : { wordsIn: 'code' };
}

type Arrangement = Awaited<ReturnType<typeof loadArrangement>>;

export function shapeTemplateList(
  gate: { isLive(key: string): boolean },
  { sections, starters, templates }: Arrangement
) {
  const keys = Object.keys(EMAIL_TEMPLATES) as EmailTemplateKey[];
  const descriptionOf = (id: string) => templates.find((t) => t.id === id)?.description ?? '';
  return {
    count: keys.length,
    templates: keys.map((key) => ({
      key,
      live: gate.isLive(key),
      ...wordsOf(key),
      description: descriptionOf(key),
    })),
    // Made by the team to start a newsletter or journey email from; never sent.
    teamTemplates: starters.map(({ id, name, content, updatedAt }) => ({
      id,
      name,
      description: descriptionOf(id),
      subject: content.subject,
      updatedAt,
      url: templateCardHref(id),
    })),
    // The page top to bottom: what propose_template_sections changes.
    arrangement: [null, ...sections].map((section) => ({
      section: section?.name ?? null,
      templates: templates
        .filter((t) => t.sectionId === (section?.id ?? null))
        .map(({ id, name }) => ({ id, name })),
    })),
    notes: [
      'A template that is not live delivers only to the email whitelist.',
      'Templates with wordsIn database are edited on /admin/email-templates: read one by key for its words and revision, and Pyre Agent can suggest a change (suggest_template_edit). Templates marked code can be read but not edited from the dashboard: a copy change is a developer task (propose a board card). Journey emails and newsletters are edited on their own pages, and Pyre Agent can suggest those changes.',
      'teamTemplates are starting points: a newsletter or journey email copies one, so changing it changes nothing already made. Read one with its id as key before changing it (propose_template_change). The description of any template, team or not, changes the same way.',
    ],
    url: EMAIL_TEMPLATES_HREF,
  };
}

export type TemplateRenderer = (
  key: EmailTemplateKey,
  record: TemplateRecord | null
) => Promise<{ subject: string; text: string }>;

/** Renders the stored words when there are some, else the code component, as a send would. */
export const defaultTemplateRenderer: TemplateRenderer = async (key, record) => {
  const props = EMAIL_PREVIEW_PROPS[key] as unknown as Record<string, unknown>;
  if (record && isEditableTemplateKey(key)) {
    const built = buildTemplateEmail(key, props as never, record.doc);
    return { subject: built.subject, text: await renderText(built.element) };
  }
  const entry = EMAIL_TEMPLATES[key] as unknown as {
    subject: (p: unknown) => string;
    Component: ComponentType<Record<string, unknown>>;
  };
  const text = await renderText(createElement(entry.Component, props));
  return { subject: entry.subject(props), text };
};

interface ReadDeps {
  gate: () => Promise<{ isLive(key: string): boolean }>;
  render: TemplateRenderer;
  load: (key: EmailTemplateKey) => Promise<TemplateRecord | null>;
  arrangement: (db: SupabaseClient) => Promise<Arrangement>;
}

const DEFAULT_DEPS: ReadDeps = {
  gate: getEmailGate,
  render: defaultTemplateRenderer,
  load: (key) => (isEditableTemplateKey(key) ? loadTemplateDoc(key) : Promise.resolve(null)),
  arrangement: loadArrangement,
};

/** The stored words and what they may use, for an editable template. */
function editableDetail(key: EmailTemplateKey, record: TemplateRecord | null) {
  if (!isEditableTemplateKey(key)) return {};
  const meta = TEMPLATE_CATALOG[key];
  if (!record) {
    return {
      wordsIn: 'code',
      editable: false,
      notes: [
        'This email has no valid saved words (the row is missing or does not parse), so it sends from its code version and cannot be suggested on until it is fixed.',
      ],
    };
  }
  return {
    revision: record.revision,
    doc: record.doc,
    fields: Object.fromEntries(
      Object.entries(meta.fields).map(([name, f]) => [
        name,
        f.flag ? `${f.label} (yes/no: set when true)` : f.label,
      ])
    ),
    ...(meta.slots
      ? {
          slots: Object.fromEntries(
            Object.entries(meta.slots).map(([name, s]) => [
              name,
              `${s.label}${s.required ? ' (required)' : ' (optional)'}: ${s.description}`,
            ])
          ),
        }
      : {}),
    ...(meta.autoBackground ? { autoBackground: true } : {}),
    ...(meta.warning ? { warning: meta.warning } : {}),
    ...(meta.group === 'staff' ? { approvedBy: 'admins only (a staff email)' } : {}),
    editUrl: templateHref(key),
    notes: [
      'Rendered with sample data: names, dates and links are examples, not a real send.',
      'To suggest a change, send the whole doc back, edited, with this revision (suggest_template_edit). Use only the listed fields as {{field}} ({{field|fallback}} for a default); wrap words that depend on a field in {{#if field}}...{{else}}...{{/if}}. Keep every required slot block ({"type":"slot","name":...}); they draw the coded sections. Values filled into paragraphs are shown as written, never as Markdown.',
    ],
  };
}

export async function readEmailTemplates(
  db: SupabaseClient,
  _reader: AgentReader,
  input: Record<string, unknown>,
  deps: Partial<ReadDeps> = {}
): Promise<Record<string, unknown> | ReadError> {
  const {
    gate: loadGate,
    render: renderTemplate,
    load,
    arrangement,
  } = { ...DEFAULT_DEPS, ...deps };
  const gate = await loadGate();
  const key = typeof input.key === 'string' ? input.key.trim().toLowerCase() : '';
  const arranged = await arrangement(db);
  if (!key) return shapeTemplateList(gate, arranged);
  const description = arranged.templates.find((t) => t.id === key)?.description ?? '';
  if (!isTemplateKey(key)) {
    const starter = arranged.starters.find((s) => s.id === key);
    if (starter) {
      const { id, name, content, updatedAt, updatedBy } = starter;
      return {
        id,
        name,
        description,
        content,
        updatedAt,
        updatedBy,
        notes: [
          'A starting point for newsletters and journey emails; it never sends. To change its words, send the whole content back, edited, with this updatedAt as baseUpdatedAt (propose_template_change). It can fill in only {{firstName|there}}.',
        ],
        url: templateCardHref(id),
      };
    }
    return {
      error: `No template "${key}". The app's: ${Object.keys(EMAIL_TEMPLATES).join(', ')}. The team's: ${arranged.starters.map((s) => `${s.id} (${s.name})`).join(', ') || 'none yet'}.`,
      status: 404,
    };
  }
  try {
    const record = await load(key);
    const { subject, text } = await renderTemplate(key, record);
    return {
      key,
      live: gate.isLive(key),
      ...wordsOf(key),
      description,
      subject,
      text: text.length > TEXT_CAP ? `${text.slice(0, TEXT_CAP)}…` : text,
      notes: ['Rendered with sample data: names, dates and links are examples, not a real send.'],
      ...editableDetail(key, record),
      url: EMAIL_TEMPLATES_HREF,
    };
  } catch (e) {
    return {
      error: `The ${key} template did not render: ${e instanceof Error ? e.message : String(e)}`,
      status: 500,
    };
  }
}

export const emailTemplatesRead: AgentRead = {
  canRead: canReadEmailTemplates,
  noAccess: 'Email templates are on the Email Templates page, which this person does not hold.',
  read: (db, reader, input) => readEmailTemplates(db, reader, input),
};
