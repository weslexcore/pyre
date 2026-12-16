// Customer email from Pyre Agent: it reads journeys and newsletters as the
// person (only with the page), and suggests changes that nothing applies
// until someone approves them. Someone holding the page approves an email
// suggestion themselves (no Suggestions page needed); approving a journey
// edit saves a new revision on the version it was made against and never
// turns the journey on; a new journey is created off and in test mode; a
// newsletter suggestion saves a draft and sends nothing.
//
// The agent is played straight through the app's agent route
// (/api/agent/pyre: the read ops and op 'suggest'); everything after that —
// intake, the review route, the journey and newsletter stores, the database —
// is the real thing. What a model would write is the evals' job.

import type { APIRequestContext } from '@playwright/test';
import { DESKTOP_ONLY_TAG } from '@pyre/e2e-utils';
import { pyreOp } from './pyre-agent-helpers';
import { EMAIL_EDITOR, SCHEDULE_VIEWER, STAFF } from './roles';
import { test as base, expect } from './test';

const REVIEW_API = '/api/admin/suggestions';

interface Made {
  journeys: string[];
  sessions: string[];
  campaigns: string[];
}

function shortId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

const test = base.extend<{ made: Made }>({
  made: async ({ db }, use) => {
    const made: Made = { journeys: [], sessions: [], campaigns: [] };
    await use(made);
    if (made.sessions.length > 0) {
      const { data: rows } = await db
        .from('agent_suggestions')
        .select('id')
        .in('agent_session_id', made.sessions);
      const ids = ((rows ?? []) as { id: string }[]).map((r) => r.id);
      if (ids.length > 0) {
        await db.from('newsletters').delete().in('suggestion_id', ids);
        await db.from('agent_suggestions').delete().in('id', ids);
      }
      await db.from('agent_suggestion_runs').delete().in('source_id', made.sessions);
      await db.from('staff_notifications').delete().in('source_id', made.sessions);
    }
    if (made.journeys.length > 0) {
      await db.from('journey_revisions').delete().in('journey_id', made.journeys);
      await db.from('journeys').delete().in('id', made.journeys);
    }
    if (made.campaigns.length > 0) {
      await db.from('newsletters').delete().in('campaign', made.campaigns);
    }
  },
});

test.describe.configure({ mode: 'parallel' });

const content = (subject: string) => ({
  type: 'blocks',
  subject,
  preview: '',
  blocks: [
    { type: 'heading', text: 'Hi {{firstName|there}},' },
    { type: 'paragraph', text: 'The sauna is warm.' },
  ],
});

const definition = (subject: string, extra: Record<string, unknown> = {}) => ({
  description: '',
  trigger: { type: 'manual' },
  steps: [
    {
      key: 'hello',
      name: 'Hello',
      timing: { anchor: 'trigger', offsetHours: 0 },
      content: content(subject),
    },
  ],
  ...extra,
});

interface Filed {
  status: number;
  body: { suggestion?: { id: string; kind: string }; reviewer?: string; error?: string };
}

async function suggest(
  request: APIRequestContext,
  email: string,
  session: string,
  kind: string,
  payload: Record<string, unknown>
): Promise<Filed> {
  return (await pyreOp(
    request,
    email,
    'suggest',
    { kind, payload, rationale: 'Asked for in the chat.' },
    session
  )) as Filed;
}

async function approve(context: APIRequestContext, id: string) {
  const response = await context.post(REVIEW_API, { data: { action: 'approve', id } });
  return {
    status: response.status(),
    body: (await response.json()) as { result?: { label: string; href: string | null } },
  };
}

test.describe('Pyre Agent and journeys', { tag: DESKTOP_ONLY_TAG }, () => {
  test('reads a journey, suggests a subject change, and the page holder approves it', async ({
    as,
    db,
    made,
    request,
  }) => {
    const id = shortId('e2e-welcome');
    made.journeys.push(id);
    const session = shortId('e2e-email-chat');
    made.sessions.push(session);
    const inserted = await db.from('journeys').insert({
      id,
      name: 'E2E welcome',
      enabled: true,
      test_mode: true,
      definition: definition('Welcome to Pyre, it is lovely to have you'),
      updated_by: 'e2e',
    });
    expect(inserted.error).toBeNull();

    // Without the Journeys page there is nothing to read.
    expect((await pyreOp(request, SCHEDULE_VIEWER.email, 'journey', { id })).status).toBe(403);

    const read = await pyreOp(request, EMAIL_EDITOR.email, 'journey', { id, stepKey: 'hello' });
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body).toMatchObject({ id, revision: 1, step: { key: 'hello' } });
    expect(String((read.body.step as { text: string }).text)).toContain('The sauna is warm');

    // Made on an old revision: refused, so it can be redone on the new one.
    const stale = await suggest(request, EMAIL_EDITOR.email, session, 'journey.edit', {
      journeyId: id,
      baseRevision: 7,
      definition: definition('Welcome to Pyre'),
    });
    expect(stale.status).toBe(409);

    const filed = await suggest(request, EMAIL_EDITOR.email, session, 'journey.edit', {
      journeyId: id,
      baseRevision: read.body.revision,
      definition: definition('Welcome to Pyre'),
      note: 'Shorter subject',
    });
    expect(filed.status, JSON.stringify(filed.body)).toBe(200);
    expect(filed.body.reviewer).toBe('you');
    const suggestionId = filed.body.suggestion?.id as string;

    // Not changed until approved; floor staff can't approve it.
    const before = await db.from('journeys').select('revision').eq('id', id).single();
    expect(before.data?.revision).toBe(1);
    const refused = await (await as(STAFF)).post(REVIEW_API, {
      data: { action: 'approve', id: suggestionId },
    });
    expect(refused.status()).toBe(403);

    const approved = await approve(await as(EMAIL_EDITOR), suggestionId);
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(approved.body.result).toEqual({ label: 'E2E welcome', href: `/admin/journeys/${id}` });

    const after = await db
      .from('journeys')
      .select('revision, enabled, test_mode, definition, updated_by')
      .eq('id', id)
      .single();
    expect(after.data).toMatchObject({
      revision: 2,
      enabled: true,
      test_mode: true,
      updated_by: EMAIL_EDITOR.email,
    });
    expect(
      (after.data as { definition: { steps: { content: { subject: string } }[] } }).definition
        .steps[0].content.subject
    ).toBe('Welcome to Pyre');
    const revision = await db
      .from('journey_revisions')
      .select('note')
      .eq('journey_id', id)
      .eq('revision', 2)
      .single();
    expect(revision.data?.note).toBe('Pyre Agent suggestion: Shorter subject');
  });

  test('a new mailing-list journey is created off and in test mode', async ({
    as,
    db,
    made,
    request,
  }) => {
    const id = shortId('e2e-signup');
    made.journeys.push(id);
    const session = shortId('e2e-email-chat');
    made.sessions.push(session);

    const filed = await suggest(request, EMAIL_EDITOR.email, session, 'journey.create', {
      id,
      name: 'E2E sign-up welcome',
      definition: definition('Thanks for joining the list', {
        trigger: { type: 'mailing-list-joined', list: 'newsletter', sources: ['promo_popup'] },
        campaign: 'e2e-signup-welcome',
      }),
    });
    expect(filed.status, JSON.stringify(filed.body)).toBe(200);
    expect(
      (await db.from('journeys').select('id').eq('id', id).maybeSingle()).data,
      'nothing is created before approval'
    ).toBeNull();

    const approved = await approve(await as(EMAIL_EDITOR), filed.body.suggestion?.id as string);
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    const row = await db
      .from('journeys')
      .select('enabled, test_mode, definition')
      .eq('id', id)
      .single();
    expect(row.data).toMatchObject({ enabled: false, test_mode: true });
    expect(
      (row.data as { definition: { trigger: { type: string } } }).definition.trigger.type
    ).toBe('mailing-list-joined');
  });

  test('someone without the Journeys page cannot suggest a journey change', async ({
    made,
    request,
  }) => {
    const session = shortId('e2e-email-chat');
    made.sessions.push(session);
    const filed = await suggest(request, SCHEDULE_VIEWER.email, session, 'journey.create', {
      id: shortId('e2e-nope'),
      name: 'Nope',
      definition: definition('Nope'),
    });
    expect(filed.status).toBe(422);
    expect(filed.body.error).toMatch(/\/admin\/journeys/);
  });
});

test.describe('Pyre Agent and newsletters', { tag: DESKTOP_ONLY_TAG }, () => {
  test('a suggested newsletter is saved as a draft and nothing is sent', async ({
    as,
    db,
    made,
    request,
  }) => {
    const session = shortId('e2e-email-chat');
    made.sessions.push(session);
    const campaign = shortId('e2e-news');
    made.campaigns.push(campaign);

    const filed = await suggest(request, EMAIL_EDITOR.email, session, 'newsletter.create', {
      campaign,
      list: 'newsletter',
      content: content('December at Pyre'),
    });
    expect(filed.status, JSON.stringify(filed.body)).toBe(200);
    expect(filed.body.reviewer).toBe('you');

    const approved = await approve(await as(EMAIL_EDITOR), filed.body.suggestion?.id as string);
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);

    const issue = await db
      .from('newsletters')
      .select('id, status, campaign, content, suggestion_id')
      .eq('suggestion_id', filed.body.suggestion?.id as string)
      .single();
    expect(issue.data).toMatchObject({ status: 'draft', campaign });
    expect((issue.data as { content: { subject: string } }).content.subject).toBe(
      'December at Pyre'
    );
    const sends = await db
      .from('email_sends')
      .select('id', { count: 'exact', head: true })
      .eq('campaign', campaign);
    expect(sends.count).toBe(0);

    // The agent reads it back as a draft, ready to send.
    const read = await pyreOp(request, EMAIL_EDITOR.email, 'newsletter', { campaign });
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body).toMatchObject({ status: 'draft', readyToSend: true });
  });
});
