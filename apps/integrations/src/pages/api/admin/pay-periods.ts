// Mark a bi-weekly pay period paid (or unpaid again) from the timesheet.
// PUT {periodStart, paid}: paid=true records who ticked it and when;
// paid=false removes the row. Admins and schedule:timesheet holders only —
// the same people who see everyone's pay. CSRF-guarded like stipends.ts.
// Every tick and untick lands in the schedule change log with who did it.

import { addDays, payPeriodStartOf } from '@pyre/schedule-core';
import type { APIRoute } from 'astro';
import { hasScheduleTimesheet } from '@/components/admin/adminTools';
import { requireAccess } from '@/lib/auth/admin';
import { getDb, type PayPeriodPaidRow } from '@/lib/db';
import { dbError, gateMutation, json, readJsonBody, sessionEmail } from '@/lib/http/route';
import { actorFromGate, logScheduleChange } from '@/lib/schedule/change-log';

export const prerender = false;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const PUT: APIRoute = async ({ cookies, request }) => {
  const gate = await gateMutation(cookies, request, (c) =>
    requireAccess(c, (access) => access.isAdmin || hasScheduleTimesheet(access))
  );
  if (gate instanceof Response) return gate;
  const body = await readJsonBody(request);
  if (body instanceof Response) return body;

  const periodStart = String(body.periodStart ?? '');
  if (!DATE_RE.test(periodStart) || payPeriodStartOf(periodStart) !== periodStart) {
    return json({ error: 'periodStart must be the first Monday of a pay period' }, 400);
  }
  if (typeof body.paid !== 'boolean') return json({ error: 'paid must be true or false' }, 400);

  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);

  const period = `${periodStart} – ${addDays(periodStart, 13)}`;

  if (!body.paid) {
    const { data: removed, error } = await db
      .from('pay_periods_paid')
      .delete()
      .eq('period_start', periodStart)
      .select('*');
    if (error) return dbError(error);
    // Only a real change is logged: unticking an unpaid period is a no-op.
    const was = (removed ?? [])[0] as PayPeriodPaidRow | undefined;
    if (was) {
      await logScheduleChange(db, {
        actor: actorFromGate(gate),
        entityType: 'pay_period',
        entityId: null,
        action: 'update',
        summary: `Pay period ${period} marked unpaid`,
        details: { periodStart, paid: false, wasPaidBy: was.paid_by, wasPaidAt: was.paid_at },
      });
    }
    return json({ ok: true, paid: null });
  }

  // Re-ticking an already-paid period keeps the original who/when.
  const { data, error } = await db
    .from('pay_periods_paid')
    .upsert(
      { period_start: periodStart, paid_by: sessionEmail(gate) },
      { onConflict: 'period_start', ignoreDuplicates: true }
    )
    .select('*')
    .maybeSingle();
  if (error) return dbError(error);
  if (data) {
    await logScheduleChange(db, {
      actor: actorFromGate(gate),
      entityType: 'pay_period',
      entityId: null,
      action: 'update',
      summary: `Pay period ${period} marked paid`,
      details: { periodStart, paid: true },
    });
    return json({ ok: true, paid: data as PayPeriodPaidRow });
  }
  const { data: existing, error: readError } = await db
    .from('pay_periods_paid')
    .select('*')
    .eq('period_start', periodStart)
    .single();
  if (readError) return dbError(readError);
  return json({ ok: true, paid: existing as PayPeriodPaidRow });
};
