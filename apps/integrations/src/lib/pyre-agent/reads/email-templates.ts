// What Pyre Agent reads of /admin/email-templates, on behalf of the person in
// the conversation: every email the app can send (the React Email registry),
// whether each is live or gated to the whitelist, and one template rendered
// with its sample props as subject and plain text — what it says, for a
// question like "what does the partner verification email say?".
//
// Gated like the page: /admin/email-templates. The whitelist's addresses are
// never read out, only whether a template is live. These templates are code:
// a change to one is a developer's job (a board card), except journey emails
// and the newsletter, whose content is written on their own pages. Server-only.

import { render } from '@react-email/components';
import type { SupabaseClient } from '@supabase/supabase-js';
import { type ComponentType, createElement } from 'react';
import { canViewPage, type PageAccess } from '@/components/admin/adminTools';
import { EMAIL_PREVIEW_PROPS } from '@/emails/preview-props';
import { EMAIL_TEMPLATES } from '@/emails/registry';
import type { EmailTemplateKey } from '@/emails/types';
import { getEmailGate } from '@/lib/email/dev-mode';
import type { AgentRead, AgentReader, ReadError } from './types';

export const EMAIL_TEMPLATES_HREF = '/admin/email-templates';
const TEXT_CAP = 6000;

/** Templates whose words are written on a dashboard page, not in code. */
export const WRITTEN_ON: Partial<Record<EmailTemplateKey, string>> = {
  journey: 'each step of a journey, on /admin/journeys',
  newsletter: 'each issue, on /admin/newsletters',
  'pyre-agent-email': 'each email Pyre Agent sends the team',
  'admin-message': 'each message, on /admin/messages',
};

export function canReadEmailTemplates(access: PageAccess): boolean {
  return canViewPage(access, EMAIL_TEMPLATES_HREF);
}

export function isTemplateKey(key: string): key is EmailTemplateKey {
  return (Object.keys(EMAIL_TEMPLATES) as string[]).includes(key);
}

export function shapeTemplateList(gate: { isLive(key: string): boolean }) {
  const keys = Object.keys(EMAIL_TEMPLATES) as EmailTemplateKey[];
  return {
    count: keys.length,
    templates: keys.map((key) => ({
      key,
      live: gate.isLive(key),
      ...(WRITTEN_ON[key] ? { wordsWrittenOn: WRITTEN_ON[key] } : { wordsIn: 'code' }),
    })),
    notes: [
      'A template that is not live delivers only to the email whitelist.',
      'Templates marked code can be read but not edited from the dashboard: a copy change is a developer task (propose a board card). Journey emails and newsletters are edited on their own pages, and Pyre Agent can suggest those changes.',
    ],
    url: EMAIL_TEMPLATES_HREF,
  };
}

export type TemplateRenderer = (
  key: EmailTemplateKey
) => Promise<{ subject: string; text: string }>;

export const defaultTemplateRenderer: TemplateRenderer = async (key) => {
  const entry = EMAIL_TEMPLATES[key] as unknown as {
    subject: (p: unknown) => string;
    Component: ComponentType<Record<string, unknown>>;
  };
  const props = EMAIL_PREVIEW_PROPS[key] as unknown as Record<string, unknown>;
  const text = await render(createElement(entry.Component, props), { plainText: true });
  return { subject: entry.subject(props), text };
};

export async function readEmailTemplates(
  _db: SupabaseClient,
  _reader: AgentReader,
  input: Record<string, unknown>,
  deps: { gate: () => Promise<{ isLive(key: string): boolean }>; render: TemplateRenderer } = {
    gate: getEmailGate,
    render: defaultTemplateRenderer,
  }
): Promise<Record<string, unknown> | ReadError> {
  const gate = await deps.gate();
  const key = typeof input.key === 'string' ? input.key.trim().toLowerCase() : '';
  if (!key) return shapeTemplateList(gate);
  if (!isTemplateKey(key)) {
    return {
      error: `No template "${key}". The templates: ${Object.keys(EMAIL_TEMPLATES).join(', ')}.`,
      status: 404,
    };
  }
  try {
    const { subject, text } = await deps.render(key);
    return {
      key,
      live: gate.isLive(key),
      ...(WRITTEN_ON[key] ? { wordsWrittenOn: WRITTEN_ON[key] } : { wordsIn: 'code' }),
      subject,
      text: text.length > TEXT_CAP ? `${text.slice(0, TEXT_CAP)}…` : text,
      notes: ['Rendered with sample data: names, dates and links are examples, not a real send.'],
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
