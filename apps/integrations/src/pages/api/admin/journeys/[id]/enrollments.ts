// Who is in a journey: GET lists enrollments (newest first, filterable by
// status and email) with each person's sends and step log from this journey,
// plus the newest people a purchase, booking or sign-up handed to it that it turned
// away (so an admin can find one and add them by hand); POST enrolls someone, takes someone out, or — for whitelisted test
// addresses only — runs their next step now, moves them to a step, or
// restarts their run.

import type { APIRoute } from 'astro';
import { allRows } from '@/lib/all-rows';
import type { EmailSendRow, JourneyEnrollmentRow } from '@/lib/db';
import { getEmailGate } from '@/lib/email/dev-mode';
import type {
  EnrollmentDto,
  EnrollmentsResponse,
  NotEnrolledDto,
  StepEventDto,
} from '@/lib/email/journeys/api-types';
import {
  enrollManually,
  exitJourney,
  moveToStep,
  restartRun,
  runStepNow,
  type StepOutcome,
} from '@/lib/email/journeys/engine';
import { describeReason } from '@/lib/email/journeys/reasons';
import { getJourneyRow, toRecord } from '@/lib/email/journeys/store';
import { beginMutation, beginRead, json, storeError } from '@/lib/http/route';

export const prerender = false;

const PAGE = '/admin/journeys';
const LIMIT = 200;
const NOT_ENROLLED_LIMIT = 50;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const OUTCOME_MESSAGES: Record<string, string> = {
  enrolled: 'Enrolled.',
  'already-enrolled': 'Already in this journey right now.',
  'cooling-down': 'Finished this journey too recently to re-enter it yet.',
  'not-whitelisted': 'The journey is in test mode and this address is not on the whitelist.',
  'no-steps': 'The journey has no steps to run.',
  unavailable: 'Storage unavailable — try again.',
  'not-found': 'That customer could not be found in Momence (or has no email).',
};

export const GET: APIRoute = async ({ cookies, params, url }) => {
  const ready = await beginRead(cookies, PAGE);
  if (ready instanceof Response) return ready;
  const journeyId = params.id ?? '';
  const status = url.searchParams.get('status');
  const q = url.searchParams.get('q')?.trim().toLowerCase();

  try {
    let query = ready.db
      .from('journey_enrollments')
      .select('*')
      .eq('journey_id', journeyId)
      .order('enrolled_at', { ascending: false })
      .limit(LIMIT + 1);
    if (status === 'active' || status === 'completed' || status === 'exited') {
      query = query.eq('status', status);
    }
    const emailLike = q ? `%${q.replace(/[%_]/g, '')}%` : null;
    if (emailLike) query = query.ilike('email', emailLike);

    // Turned away at the door: no enrollment row, so the step log carries the email.
    let refused = ready.db
      .from('journey_step_events')
      .select('member_id, email, detail, created_at')
      .eq('journey_id', journeyId)
      .eq('kind', 'not-enrolled')
      .order('created_at', { ascending: false })
      .limit(NOT_ENROLLED_LIMIT);
    if (emailLike) refused = refused.ilike('email', emailLike);

    const [rowsRes, countsRes, refusedRes, gate] = await Promise.all([
      query,
      allRows<{ status: 'active' | 'completed' | 'exited' }>(() =>
        ready.db
          .from('journey_enrollments')
          .select('status')
          .eq('journey_id', journeyId)
          .order('id')
      ),
      refused,
      getEmailGate(),
    ]);
    if (rowsRes.error) throw new Error(rowsRes.error.message);
    if (countsRes.error) throw new Error(countsRes.error.message);
    if (refusedRes.error) throw new Error(refusedRes.error.message);

    const rows = (rowsRes.data as JourneyEnrollmentRow[]).slice(0, LIMIT);
    // By address: an enrollment keyed on email (a mailing-list sign-up) has no
    // member id, and every send records the address it went to.
    const emails = [...new Set(rows.map((r) => r.email))];
    const sendsByEmail = new Map<string, EmailSendRow[]>();
    if (emails.length > 0) {
      const { data, error } = await allRows<EmailSendRow>(() =>
        ready.db
          .from('email_sends')
          .select('*')
          .eq('journey_id', journeyId)
          .in('email', emails)
          .order('sent_at', { ascending: true })
          .order('id')
      );
      if (error) throw new Error(error.message);
      for (const send of data) {
        const key = send.email.toLowerCase();
        const list = sendsByEmail.get(key) ?? [];
        list.push(send);
        sendsByEmail.set(key, list);
      }
    }

    const eventsByEnrollment = new Map<string, StepEventDto[]>();
    if (rows.length > 0) {
      const { data, error } = await allRows<{
        enrollment_id: string;
        kind: StepEventDto['kind'];
        step_key: string | null;
        detail: string | null;
        created_at: string;
      }>(() =>
        ready.db
          .from('journey_step_events')
          .select('enrollment_id, kind, step_key, detail, created_at')
          .in(
            'enrollment_id',
            rows.map((r) => r.id)
          )
          .order('created_at', { ascending: true })
          .order('id')
      );
      if (error) throw new Error(error.message);
      for (const e of data) {
        const list = eventsByEnrollment.get(e.enrollment_id) ?? [];
        list.push({
          kind: e.kind,
          stepKey: e.step_key,
          detail: describeReason(e.detail),
          at: e.created_at,
        });
        eventsByEnrollment.set(e.enrollment_id, list);
      }
    }

    const counts = { active: 0, completed: 0, exited: 0 };
    for (const r of countsRes.data) counts[r.status] += 1;

    const enrollments: EnrollmentDto[] = rows.map((r) => {
      // A re-entered member's sends belong to the run they happened in.
      const runStart = Date.parse(r.enrolled_at);
      const runEnd = r.ended_at ? Date.parse(r.ended_at) + 60_000 : Number.POSITIVE_INFINITY;
      return {
        id: r.id,
        memberId: r.member_id,
        email: r.email,
        status: r.status,
        cycle: r.cycle,
        currentStepKey: r.current_step_key,
        nextAt: r.next_at,
        exitReason: r.exit_reason ? describeReason(r.exit_reason) : null,
        enrolledAt: r.enrolled_at,
        endedAt: r.ended_at,
        sends: (sendsByEmail.get(r.email) ?? [])
          .filter((s) => {
            const at = Date.parse(s.sent_at);
            return at >= runStart - 60_000 && at <= runEnd;
          })
          .map((s) => ({
            stepId: s.step_id,
            subject: s.subject,
            status: s.status,
            sentAt: s.sent_at,
            deliveredAt: s.delivered_at,
            openedAt: s.opened_at,
            clickedAt: s.clicked_at,
            bouncedAt: s.bounced_at,
            error: s.error,
          })),
        events: eventsByEnrollment.get(r.id) ?? [],
        testable: gate.isAllowed(r.email),
      };
    });

    const notEnrolled: NotEnrolledDto[] = (
      refusedRes.data as {
        member_id: number | null;
        email: string | null;
        detail: string | null;
        created_at: string;
      }[]
    ).map((r) => ({
      memberId: r.member_id,
      email: r.email ?? '',
      reason: describeReason(r.detail),
      at: r.created_at,
    }));

    const body: EnrollmentsResponse = {
      enrollments,
      counts,
      truncated: (rowsRes.data as unknown[]).length > LIMIT,
      notEnrolled,
    };
    return json(body);
  } catch (e) {
    return storeError('Journeys', e);
  }
};

export const POST: APIRoute = async ({ cookies, params, request }) => {
  const ready = await beginMutation(cookies, request, PAGE);
  if (ready instanceof Response) return ready;
  const { action, email, memberId, enrollmentId, stepKey } = ready.body as {
    action?: unknown;
    email?: unknown;
    memberId?: unknown;
    enrollmentId?: unknown;
    stepKey?: unknown;
  };

  const row = await getJourneyRow(params.id ?? '');
  if (!row) return json({ error: 'Journey not found' }, 404);
  const record = toRecord(row).record;
  if (!record) return json({ error: 'This journey has an invalid definition — fix it first' }, 409);

  if (action === 'enroll') {
    // By Momence member id (picked from the customer search) or by email.
    // Manual adds skip the journey's re-entry rule: someone who already went
    // through it starts a fresh run.
    let who: { memberId: number } | { email: string };
    if (typeof memberId === 'number' && Number.isInteger(memberId)) {
      who = { memberId };
    } else {
      const address = typeof email === 'string' ? email.trim().toLowerCase() : '';
      if (!EMAIL_RE.test(address))
        return json({ error: 'Pick a customer or enter a valid email' }, 400);
      who = { email: address };
    }
    const result = await enrollManually(record, who, ready.email);
    const base = OUTCOME_MESSAGES[result.outcome] ?? result.outcome;
    const message = result.outcome === 'enrolled' && result.email ? `Added ${result.email}.` : base;
    return json({ outcome: result.outcome, message }, result.outcome === 'enrolled' ? 200 : 409);
  }

  if (action === 'exit') {
    if (typeof enrollmentId !== 'string') return json({ error: 'enrollmentId is required' }, 400);
    const { data, error } = await ready.db
      .from('journey_enrollments')
      .select('id, email, member_id, status, current_step_key')
      .eq('id', enrollmentId)
      .eq('journey_id', record.id)
      .maybeSingle();
    if (error) return json({ error: error.message }, 503);
    if (!data) return json({ error: 'Enrollment not found' }, 404);
    if (data.status !== 'active') return json({ error: 'They are no longer in this journey' }, 409);
    await exitJourney(
      record,
      data,
      `removed-by:${ready.email}`,
      data.current_step_key ?? undefined
    );
    return json({ ok: true });
  }

  if (action === 'run-now' || action === 'move' || action === 'restart') {
    if (typeof enrollmentId !== 'string') return json({ error: 'enrollmentId is required' }, 400);
    const { data, error } = await ready.db
      .from('journey_enrollments')
      .select('email, status')
      .eq('id', enrollmentId)
      .eq('journey_id', record.id)
      .maybeSingle();
    if (error) return json({ error: error.message }, 503);
    if (!data) return json({ error: 'Enrollment not found' }, 404);
    // Test controls skip the journey's timing: never for a real customer.
    const gate = await getEmailGate();
    if (!gate.isAllowed(data.email)) {
      return json(
        {
          error: 'Test controls only work for whitelisted addresses (Email Templates > whitelist)',
        },
        403
      );
    }

    if (action === 'move') {
      if (typeof stepKey !== 'string') return json({ error: 'stepKey is required' }, 400);
      const moved = await moveToStep(record, enrollmentId, stepKey, ready.email);
      if (!moved.ok) return json({ error: moved.error }, 409);
      const name = record.definition.steps.find((s) => s.key === stepKey)?.name || stepKey;
      return json({
        message: `Moved to "${name}". Run it now, or it runs on the next hourly tick.`,
      });
    }

    if (action === 'restart') {
      const restarted = await restartRun(record, enrollmentId, ready.email);
      if (!restarted.ok) return json({ error: restarted.error }, 409);
      return json({
        message:
          restarted.outcome === 'enrolled'
            ? 'Started a fresh run from the first step. Its emails will send again.'
            : (OUTCOME_MESSAGES[restarted.outcome] ?? restarted.outcome),
      });
    }

    const ran = await runStepNow(record, enrollmentId);
    if (!ran.ok) return json({ error: ran.error }, 409);
    const name = ran.stepKey
      ? record.definition.steps.find((s) => s.key === ran.stepKey)?.name || ran.stepKey
      : null;
    return json({ message: describeOutcome(ran.outcome, name), outcome: ran.outcome.kind });
  }

  return json({ error: 'Unknown action' }, 400);
};

function describeOutcome(outcome: StepOutcome, stepName: string | null): string {
  const step = stepName ? `"${stepName}"` : 'the step';
  switch (outcome.kind) {
    case 'sent':
      return `Sent ${step}.`;
    case 'advanced':
      return outcome.reason === 'completed'
        ? 'No steps left - they finished the journey.'
        : `Skipped ${step}: ${describeReason(outcome.reason)}.`;
    case 'exited':
      return `They left the journey at ${step}: ${describeReason(outcome.reason)}.`;
    case 'deferred':
      return `${step} is waiting: ${describeReason(outcome.reason)}.`;
    case 'would-send':
      return outcome.label;
  }
}
