// journey.edit: a new definition (and name) for a journey, saved by the
// approver the way the journey editor saves it — against the revision the
// edit was made on, so a newer save is never overwritten — with the same
// checks (schema, unknown merge fields, removed steps) and the same follow-up
// (people waiting on a step whose timing changed are rescheduled). The
// journey's enabled and test-mode switches are never touched.

import { rescheduleWaiting } from '@/lib/email/journeys/engine';
import {
  definitionProblems,
  getJourneyRow,
  saveJourney,
  toRecord,
} from '@/lib/email/journeys/store';
import { journeyHref } from '../email-kinds';
import { PAYLOAD_PARSERS } from '../types';
import { assertCanApply } from './email-access';
import { withJourneyEventDetails } from './email-events';
import type { KindHandler } from './handler';

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export const journeyEdit: KindHandler<'journey.edit'> = {
  parse: PAYLOAD_PARSERS['journey.edit'],

  async validate(_db, payload) {
    const row = await getJourneyRow(payload.journeyId);
    if (!row) return { ok: false, status: 404, error: 'That journey no longer exists' };
    if (row.archived) {
      return { ok: false, status: 422, error: 'That journey is archived; restore it to edit it' };
    }
    if (row.revision !== payload.baseRevision) {
      return {
        ok: false,
        status: 409,
        error: `Someone saved this journey since the edit was made (it is now at revision ${row.revision}, the edit was made on ${payload.baseRevision}). Read it again and make the edit against the new version.`,
      };
    }
    const current = toRecord(row).record?.definition ?? null;
    const problems = definitionProblems(payload.definition, current);
    if (problems.length > 0) return { ok: false, status: 422, error: problems.join('; ') };
    const name = payload.name || row.name;
    if (name === row.name && current && same(payload.definition, current)) {
      return { ok: false, status: 422, error: 'The edit changes nothing' };
    }
    const definition = await withJourneyEventDetails(payload.definition);
    if (!definition.ok) return definition;
    return {
      ok: true,
      payload: {
        ...payload,
        definition: definition.value,
        name,
        previousName: row.name,
        previousDefinition: current,
      },
      target: { type: 'journey', id: row.id },
    };
  },

  async apply(_db, payload, context) {
    const actor = await assertCanApply('journey.edit', context.actor);
    const row = await getJourneyRow(payload.journeyId);
    if (!row) throw new Error('That journey no longer exists');
    const result = {
      resultType: 'journey' as const,
      resultId: row.id,
      label: payload.name || row.name,
      href: journeyHref(row.id),
    };
    // A retry after a crash finds the definition the first attempt saved.
    if (row.revision > payload.baseRevision && same(row.definition, payload.definition)) {
      return result;
    }

    const saved = await saveJourney(
      row.id,
      {
        name: payload.name,
        definition: payload.definition,
        baseRevision: payload.baseRevision,
        note: `Pyre Agent suggestion${payload.note ? `: ${payload.note}` : ''}`.slice(0, 300),
      },
      actor
    );
    if (!saved.ok) {
      throw new Error(
        saved.issues?.length ? `${saved.error}: ${saved.issues.join('; ')}` : saved.error
      );
    }
    const record = toRecord(saved.row).record;
    if (record && saved.timingChanged && saved.timingChanged.length > 0) {
      await rescheduleWaiting(record, saved.timingChanged).catch((e) =>
        console.error('[suggestions] journey reschedule failed:', e)
      );
    }
    return result;
  },
};
