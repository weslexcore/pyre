// Overtime pay (the "Pay" section of /admin/schedule/settings): whether hours
// past a weekly threshold pay more, and how much (a multiplier of each
// person's rate, or a set hourly rate). Admin-only, like pay rates.
// Special-day pay is set on each special day (/api/admin/opening-hours).
//
//   GET → { overtime: { enabled, afterHours, mode, value } }
//   PUT { enabled, afterHours, mode, value } → { overtime }

import {
  MAX_OVERTIME_AFTER_HOURS,
  parseOvertimeAfterHours,
  parsePayRule,
} from '@pyre/schedule-core';
import type { APIRoute } from 'astro';
import { requireAdmin } from '@/lib/auth/admin';
import { getDb } from '@/lib/db';
import { gateMutation, json, readJsonBody } from '@/lib/http/route';
import { loadOvertimeSettings, saveOvertimeSettings } from '@/lib/schedule/pay-rules';

export const prerender = false;

export const GET: APIRoute = async ({ cookies }) => {
  const gate = await requireAdmin(cookies);
  if (gate instanceof Response) return gate;
  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);
  try {
    return json({ overtime: await loadOvertimeSettings(db) });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : 'Could not load pay settings' }, 500);
  }
};

export const PUT: APIRoute = async ({ cookies, request }) => {
  const gate = await gateMutation(cookies, request, requireAdmin);
  if (gate instanceof Response) return gate;
  const db = getDb();
  if (!db) return json({ error: 'Storage unavailable' }, 503);
  const body = await readJsonBody(request);
  if (body instanceof Response) return body;

  if (typeof body.enabled !== 'boolean') return json({ error: 'enabled must be a boolean' }, 400);
  const afterHours = parseOvertimeAfterHours(body.afterHours);
  if (afterHours === null) {
    return json(
      { error: `afterHours must be more than 0 and at most ${MAX_OVERTIME_AFTER_HOURS}` },
      400
    );
  }
  const rule = parsePayRule({ mode: body.mode, value: body.value }, 'overtime');
  if (typeof rule === 'string') return json({ error: rule }, 400);
  if (rule === null) return json({ error: 'mode and value are required' }, 400);

  const settings = { enabled: body.enabled, afterHours, ...rule };
  const error = await saveOvertimeSettings(
    db,
    settings,
    (gate.user.email ?? '').toLowerCase() || null
  );
  if (error) return json({ error }, 500);
  return json({ overtime: settings });
};
