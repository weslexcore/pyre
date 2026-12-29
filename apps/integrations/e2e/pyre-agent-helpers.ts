// Shared by the Pyre Agent specs: the mock Eve app's control API
// (mock-server/eve.ts), the scheduling agent's side of a draft (saving its
// proposal through the app's real /api/agent/proposals), and a `test` that
// gives each test a calendar week of its own (schedule-helpers.ts) and
// removes every draft, request, proposal and conversation it made there.

import { type APIRequestContext, type Page, request as playwrightRequest } from '@playwright/test';
import { ensureAuthUser, uniqueTag } from '@pyre/e2e-utils';
import { addDays, todayEastern } from '@pyre/schedule-core';
import type { SupabaseClient } from '@supabase/supabase-js';
import { AGENT_API_SECRET, AGENTS_PATH } from './agent-secrets';
import type { EveSessionView, EveState, ScriptTurn } from './mock-server/eve';
import { APP_URL, MOCK_URL } from './ports';
import { ADMIN, OFF_SHIFT_DUTY, PASSWORD, type Role, SCHEDULER } from './roles';
import { test as base, expect } from './schedule-helpers';
import { open } from './test';

export { OFF_SHIFT_DUTY };

const agentAuth = { Authorization: `Bearer ${AGENT_API_SECRET}` };

/** The mock Eve app's control API. */
export const eve = {
  /** A knowledge session whose opening message contains `match` plays `turns`, one per message. */
  async script(match: string, turns: ScriptTurn[]): Promise<void> {
    const response = await fetch(`${MOCK_URL}${AGENTS_PATH}/__scripts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ match, turns }),
    });
    expect(response.ok, 'script the mock agent').toBe(true);
  },
  async sessions(): Promise<EveSessionView[]> {
    return (await (await fetch(`${MOCK_URL}${AGENTS_PATH}/__sessions`)).json()) as EveSessionView[];
  },
  async session(id: string): Promise<EveSessionView> {
    const found = (await eve.sessions()).find((s) => s.id === id);
    if (!found) throw new Error(`The mock agent has no session ${id}`);
    return found;
  },
  /**
   * Scheduler sessions opened for one week since `since` (ms), oldest first.
   * Weeks are reused by later tests on the same worker, and the mock keeps
   * every session, so specs go through the `agent` fixture, which passes the
   * test's start.
   */
  async schedulerSessions(weekStart: string, since = 0): Promise<EveSessionView[]> {
    return (await eve.sessions()).filter(
      (s) =>
        s.role === 'scheduler' &&
        s.createdAt >= since &&
        s.messages.some((m) => m.includes(weekStart))
    );
  },
  /** Knowledge sessions whose opening message contains `match`. */
  async knowledgeSessions(match: string): Promise<EveSessionView[]> {
    return (await eve.sessions()).filter(
      (s) => s.role === 'knowledge' && s.messages[0]?.includes(match)
    );
  },
  async setState(id: string, state: EveState): Promise<void> {
    const response = await fetch(`${MOCK_URL}${AGENTS_PATH}/__sessions/${encodeURIComponent(id)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ state }),
    });
    expect(response.ok, `move ${id} to ${state}`).toBe(true);
  },
  /** Finish a held turn (ScriptTurn.hold) with its scripted answer. */
  async release(id: string): Promise<void> {
    const response = await fetch(
      `${MOCK_URL}${AGENTS_PATH}/__sessions/${encodeURIComponent(id)}/release`,
      { method: 'POST' }
    );
    expect(response.ok, `release the held turn of ${id}`).toBe(true);
  },
  /** The one knowledge session opened for `match`, once the app has opened it. */
  async knowledgeSession(match: string): Promise<EveSessionView> {
    await expect
      .poll(async () => (await eve.knowledgeSessions(match)).length, { timeout: 15_000 })
      .toBe(1);
    return (await eve.knowledgeSessions(match))[0] as EveSessionView;
  },
  /** The agent's report that a task-comment mention's turn ended, once the comment's POST has returned. */
  async reportMention(id: string): Promise<{ ok: boolean; closed: boolean }> {
    const response = await fetch(
      `${MOCK_URL}${AGENTS_PATH}/__sessions/${encodeURIComponent(id)}/report-mention`,
      { method: 'POST' }
    );
    expect(response.status, 'report the mention ended').toBe(200);
    return (await response.json()) as { ok: boolean; closed: boolean };
  },
  /** The agent's report that the turn an email started has ended. */
  async reportEmail(id: string): Promise<{ ok: boolean; closed: boolean }> {
    const response = await fetch(
      `${MOCK_URL}${AGENTS_PATH}/__sessions/${encodeURIComponent(id)}/report-email`,
      { method: 'POST' }
    );
    expect(response.status, 'report the email run ended').toBe(200);
    return (await response.json()) as { ok: boolean; closed: boolean };
  },
  /** Release the real completion callback after the routine start has returned. */
  async reportRoutine(id: string): Promise<void> {
    const response = await fetch(
      `${MOCK_URL}${AGENTS_PATH}/__sessions/${encodeURIComponent(id)}/report-routine`,
      { method: 'POST' }
    );
    expect(response.status, 'report routine completion').toBe(200);
    expect(await response.json()).toEqual({ ok: true, closed: true });
  },
};

/** What the scheduling agent's save_proposal sends. */
export interface DraftPayload {
  weekStart: string;
  agentSessionId: string;
  rationale?: string;
  summary?: { uncoveredShifts?: number; warnings?: string[] };
  shifts?: Array<{
    key: string;
    shiftDate: string;
    label: string;
    startsAt: string;
    endsAt: string;
    staffNeeded: number;
  }>;
  assignments?: Array<{
    shiftId?: string;
    shiftKey?: string;
    staffId: string;
    duties?: string[];
  }>;
  dutyAssignments?: Array<{ dutyKey: string; date: string; staffId: string }>;
}

/** Play the scheduling agent: save its draft for the week, as save_proposal does. */
export async function saveDraft(
  request: APIRequestContext,
  payload: DraftPayload
): Promise<string> {
  const response = await request.post('/api/agent/proposals', {
    headers: agentAuth,
    data: {
      rationale: 'E2E draft rationale.',
      summary: { uncoveredShifts: 0, partialAvailabilityPlacements: 0, warnings: [] },
      shifts: [],
      assignments: [],
      dutyAssignments: [],
      source: 'manual',
      ...payload,
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  return ((await response.json()) as { proposalId: string }).proposalId;
}

/** One /api/agent/pyre call as pyre-agents makes it for `email`. */
export async function pyreOp(
  request: APIRequestContext,
  email: string,
  op: string,
  input: Record<string, unknown>,
  sessionId = 'e2e-direct-session'
) {
  const response = await request.post('/api/agent/pyre', {
    headers: agentAuth,
    data: { email, sessionId, op, input },
  });
  return { status: response.status(), body: (await response.json()) as Record<string, unknown> };
}

/** Ask Pyre Agent in the chat and wait for the answer. */
export async function ask(page: Page, question: string, answer: string | RegExp): Promise<void> {
  const composer = page.getByLabel('Your question');
  await composer.fill(question);
  // A question that did not reach the chat's state shows as an empty box and
  // a disabled Send: fail on that here, not on a click that waits out the test.
  await expect(composer).toHaveValue(question);
  await expect(page.getByRole('button', { name: 'Send' })).toBeEnabled();
  await page.getByRole('button', { name: 'Send' }).click();
  await expect(page.getByText(answer).last()).toBeVisible({ timeout: 30_000 });
}

/** Open the Pyre Agent chat, optionally on one conversation. */
export async function openChat(page: Page, conversation?: string): Promise<void> {
  await open(
    page,
    conversation ? `/admin/ask?c=${encodeURIComponent(conversation)}` : '/admin/ask'
  );
}

/** The draft card for a week in the chat. */
export function draftCard(page: Page, weekLabel: string) {
  return page.getByRole('region', { name: `Schedule draft for the week of ${weekLabel}` });
}

/** "Mon Nov 30" for a YYYY-MM-DD, as the app labels a week. */
export function weekLabel(weekStart: string): string {
  return new Date(`${weekStart}T12:00:00Z`).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function check(error: { message: string } | null, what: string) {
  if (error) throw new Error(`${what}: ${error.message}`);
}

/** Remove a week's drafts and everything hanging off them. */
async function clearDrafts(db: SupabaseClient, weekStart: string): Promise<void> {
  const { data, error } = await db
    .from('schedule_proposals')
    .select('id')
    .eq('week_start', weekStart);
  check(error, `read proposals for ${weekStart}`);
  const ids = ((data ?? []) as { id: string }[]).map((p) => p.id);
  if (ids.length > 0) {
    check(
      (await db.from('shift_assignments').delete().in('proposal_id', ids)).error,
      'clear drafted assignments'
    );
    check((await db.from('shifts').delete().in('proposal_id', ids)).error, 'clear drafted shifts');
    check(
      (await db.from('duty_assignments').delete().in('proposal_id', ids)).error,
      'clear drafted duties'
    );
    check(
      (await db.from('staff_notifications').delete().in('source_id', ids)).error,
      'clear draft notifications'
    );
  }
  check(
    (await db.from('schedule_draft_messages').delete().eq('week_start', weekStart)).error,
    'clear draft threads'
  );
  check(
    (await db.from('schedule_draft_requests').delete().eq('week_start', weekStart)).error,
    'clear draft requests'
  );
  check(
    (await db.from('schedule_proposals').delete().eq('week_start', weekStart)).error,
    'clear proposals'
  );
  check(
    (
      await db
        .from('duty_assignments')
        .delete()
        .eq('duty_key', OFF_SHIFT_DUTY.key)
        .gte('duty_date', weekStart)
        .lte('duty_date', addDays(weekStart, 6))
    ).error,
    'clear off-shift duties'
  );
}

/**
 * Remove the Pyre Agent conversations a test opened (by its marker): the
 * mock agent's sessions, plus proposals a test made straight through the
 * agent API under a session id that starts with the marker.
 */
async function clearConversations(db: SupabaseClient, marker: string): Promise<void> {
  const sessionIds = (await eve.sessions())
    .filter((s) => s.messages.some((m) => m.includes(marker)))
    .map((s) => s.id);
  check(
    (await db.from('pyre_agent_actions').delete().like('session_id', `${marker}%`)).error,
    'clear direct proposals'
  );
  if (sessionIds.length === 0) return;
  check(
    (await db.from('pyre_agent_actions').delete().in('session_id', sessionIds)).error,
    'clear proposals in the chat'
  );
  check(
    (await db.from('knowledge_queries').delete().in('session_id', sessionIds)).error,
    'clear the audit log'
  );
  check(
    (await db.from('pyre_agent_queued_messages').delete().in('conversation_id', sessionIds)).error,
    'clear queued chat messages'
  );
  check(
    (await db.from('pyre_agent_conversation_pins').delete().in('conversation_id', sessionIds))
      .error,
    'clear pins'
  );
  for (const id of sessionIds) {
    check(
      (await db.from('staff_notifications').delete().like('href', `%${id}%`)).error,
      'clear chat notifications'
    );
  }
}

interface AgentFixtures {
  /** Monday of this test's own week (schedule-helpers' days.ahead()). */
  week: string;
  /** The scheduler sessions this test opened for its week, oldest first. */
  schedulerSessions: () => Promise<EveSessionView[]>;
  /** A string unique to this test, to put in every question so the mock agent finds its script. */
  marker: string;
  /** A day of this test's week, YYYY-MM-DD. */
  dayOf: (offset: number) => string;
  /** A private identity so concurrent repeats cannot revoke each other's grant. */
  revocableScheduler: { email: string; id: string; client: APIRequestContext };
}

export const test = base.extend<AgentFixtures>({
  week: async ({ db, days }, use) => {
    const week = addDays(todayEastern(), days.ahead(0));
    await clearDrafts(db, week);
    await use(week);
    await clearDrafts(db, week);
  },
  schedulerSessions: async ({ week }, use) => {
    const since = Date.now();
    await use(() => eve.schedulerSessions(week, since));
  },
  marker: async ({ db, page }, use, testInfo) => {
    const marker = uniqueTag(testInfo, 'E2E-PA').replace(/\s+/g, '-');
    await use(marker);
    // The chat goes on asking about its conversation (its title, once it is
    // answered). Close it first, or it asks for one that has just been deleted.
    const contexts = page.context().browser()?.contexts() ?? [page.context()];
    await Promise.all(contexts.flatMap((context) => context.pages()).map((open) => open.close()));
    await clearConversations(db, marker);
  },
  dayOf: async ({ week }, use) => {
    await use((offset) => addDays(week, offset));
  },
  revocableScheduler: async ({ db, as, marker }, use) => {
    const email = `${marker.toLowerCase()}@e2e.test`;
    const userId = await ensureAuthUser(db, { email, password: PASSWORD, displayName: marker });
    const admin = await as(ADMIN);
    const client = await playwrightRequest.newContext({ baseURL: APP_URL });
    let id: string | undefined;
    try {
      const inserted = await db
        .from('staff')
        .insert({
          email,
          user_id: userId,
          display_name: marker,
          active: true,
          pages: SCHEDULER.pages,
        })
        .select('id')
        .single();
      check(inserted.error, 'seed private scheduler');
      id = inserted.data!.id as string;
      // Use the real update route to invalidate the app's cached staff roster.
      const grant = await admin.patch('/api/admin/users', { data: { id, pages: SCHEDULER.pages } });
      expect(grant.status(), await grant.text()).toBe(200);
      const login = await client.post('/api/auth/password', {
        data: { email, password: PASSWORD },
      });
      expect(login.status(), await login.text()).toBe(200);
      await use({ email, id, client });
    } finally {
      await client.dispose();
      if (id) {
        const removed = await admin.delete(`/api/admin/users?id=${encodeURIComponent(id)}`);
        expect(removed.status(), await removed.text()).toBe(200);
      } else {
        check((await db.auth.admin.deleteUser(userId)).error, 'remove private scheduler login');
      }
    }
  },
});

export { expect };

/** The staff notifications a person got about one proposal. */
export async function proposalNotices(db: SupabaseClient, email: string, proposalId: string) {
  const { data, error } = await db
    .from('staff_notifications')
    .select('kind, title, href, source_type, source_id')
    .eq('recipient_email', email)
    .eq('source_id', proposalId);
  check(error, 'read notifications');
  return data ?? [];
}

/** Schedule notifications a staff member got about shifts or proposals in a set. */
export async function scheduleNotices(db: SupabaseClient, email: string, sourceIds: string[]) {
  const { data, error } = await db
    .from('staff_notifications')
    .select('kind, title, source_type, source_id')
    .eq('recipient_email', email)
    .eq('kind', 'schedule_change')
    .in('source_id', sourceIds);
  check(error, 'read schedule notifications');
  return data ?? [];
}

/** A role's API client, signed in, that keeps cookies (the routes are CSRF-checked on Origin only). */
export type AsRole = (role: Role) => Promise<APIRequestContext>;
