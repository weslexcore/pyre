// A person's own quick picks for task reminders (lib/boards/reminder-presets),
// offered on every card they open. Personal, keyed by the session email:
// nobody reads or changes anyone else's.
//
//   GET                              → { presets: [{ id, amount, unit, time }] }
//   POST   { amount, unit, time? }   → { preset } 201 (time for days and weeks)
//   DELETE ?id=<uuid>                → { ok: true }

import { BOARDS_HREF } from '@/components/admin/adminTools';
import {
  MAX_REMINDER_PRESETS,
  parsePreset,
  type SavedReminderPreset,
} from '@/lib/boards/reminder-presets';
import type { BoardReminderPresetRow } from '@/lib/db';
import {
  type APIRoute,
  beginDelete,
  beginMutation,
  beginRead,
  dbError,
  isUuidParam,
  json,
  sessionEmail,
} from '@/lib/http/route';

const toPreset = (row: BoardReminderPresetRow): SavedReminderPreset => ({
  id: row.id,
  amount: row.amount,
  unit: row.unit,
  time: row.at_time,
});

export const GET: APIRoute = async ({ cookies }) => {
  const ready = await beginRead(cookies, BOARDS_HREF);
  if (ready instanceof Response) return ready;

  const { data, error } = await ready.db
    .from('board_reminder_presets')
    .select('*')
    .eq('user_email', sessionEmail(ready.gate))
    .order('created_at', { ascending: true });
  if (error) return dbError(error);
  return json({ presets: ((data ?? []) as BoardReminderPresetRow[]).map(toPreset) });
};

export const POST: APIRoute = async ({ cookies, request }) => {
  const ready = await beginMutation(cookies, request, BOARDS_HREF);
  if (ready instanceof Response) return ready;
  const { db, email, body } = ready;

  const parsed = parsePreset(body);
  if (!parsed.ok) return json({ error: parsed.error }, 400);

  const { count, error: countError } = await db
    .from('board_reminder_presets')
    .select('id', { count: 'exact', head: true })
    .eq('user_email', email);
  if (countError) return dbError(countError);
  if ((count ?? 0) >= MAX_REMINDER_PRESETS) {
    return json({ error: `You can keep ${MAX_REMINDER_PRESETS}; remove one first` }, 400);
  }

  const { amount, unit, time } = parsed.value;
  const { data, error } = await db
    .from('board_reminder_presets')
    .insert({ user_email: email, amount, unit, at_time: time })
    .select('*')
    .single();
  if (error) return dbError(error, 'You already have that one');
  return json({ preset: toPreset(data as BoardReminderPresetRow) }, 201);
};

export const DELETE: APIRoute = async ({ cookies, request, url }) => {
  const ready = await beginDelete(cookies, request, BOARDS_HREF);
  if (ready instanceof Response) return ready;

  const id = url.searchParams.get('id');
  if (!isUuidParam(id)) return json({ error: 'id must be a UUID' }, 400);
  const { error } = await ready.db
    .from('board_reminder_presets')
    .delete()
    .eq('id', id)
    .eq('user_email', ready.email);
  if (error) return dbError(error);
  return json({ ok: true });
};
