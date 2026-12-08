// Save the drafted week as a proposal batch via the integrations app (the
// single validated write path). Server-side errors — including the hard
// time-off conflict report — come back verbatim so the model can fix and
// resubmit. AGENT_FORCE_DRY_RUN=1 (evals) validates without writing.
//
// Exposed to the model only in scheduler sessions — see agent/tools/role_tools.ts.

import { defineTool } from 'eve/tools';
import { z } from 'zod';
import { postProposal } from '../api';

const timeString = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'HH:MM');
const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');

export const saveProposalTool = defineTool({
  description:
    'Save the drafted schedule for one week as a proposal for admin review. Call exactly once per drafting or refinement turn, after get_week_context; a save supersedes your previous draft for the week. Assignments reference existing shifts by shiftId, or new shifts (in this payload) by shiftKey. On validation/conflict errors, fix the draft and call again. A successful save returns `onCall`: who the server would put on call for each shift the draft changes (on-call covers a whole day, so every shift on a day gets the same person), worked out from your draft (you do not assign on-call).',
  inputSchema: z.object({
    weekStart: dateString.describe('Monday of the drafted week'),
    rationale: z
      .string()
      .max(8000)
      .describe('Short markdown for the admin: one bullet per day + a Tradeoffs section'),
    summary: z
      .object({
        uncoveredShifts: z.number().int().min(0).default(0),
        partialAvailabilityPlacements: z.number().int().min(0).default(0),
        warnings: z.array(z.string()).default([]),
      })
      .describe('Machine-readable counts and warnings shown as badges'),
    shifts: z
      .array(
        z.object({
          key: z.string().min(1).describe('Payload-local key assignments can reference'),
          shiftDate: dateString,
          label: z.string().min(1).max(40),
          startsAt: timeString,
          endsAt: timeString,
          staffNeeded: z.number().int().min(0).max(20),
          notes: z.string().max(500).nullish(),
        })
      )
      .default([])
      .describe('Extra shifts beyond the synced coverage windows (usually empty)'),
    assignments: z
      .array(
        z.object({
          shiftId: z.string().nullish().describe('Existing shift id (from get_week_context)'),
          shiftKey: z.string().nullish().describe("A new shift's key from this payload"),
          staffId: z.string().min(1),
          startsAt: timeString
            .nullish()
            .describe("Defaults to the shift's defaultHours (from get_week_context)"),
          endsAt: timeString.nullish(),
          duties: z
            .array(z.string())
            .default([])
            .describe(
              "Jobs this person holds within their hours. Only keys from get_week_context's `duties` list are accepted (admins edit that list), and only those in the shift's `dutyKeys` (the duties done on its day). A duty with `requiresTraining` goes only to someone in its `trainedStaffIds`. Halves with the same `side` pair across set-up and break down — whoever takes A at set-up takes A at break down — and each half's `sessionDefault` is the in-session duty it usually comes with. Propose them on every assignment, only for phases the person is on the shift for, and never duplicate a duty another person on the same shift already holds."
            ),
          notes: z
            .string()
            .max(500)
            .nullish()
            .describe(
              "A short note for this person on this shift: something they're responsible for that isn't a duty, written as you'd say it to them (\"Restock the towels before open\", \"Train Omar on the plunge check\"). Only when the standing instructions, the admin note, or a refinement asks for it; leave it out otherwise. Never repeat a duty here."
            ),
        })
      )
      .default([])
      .describe('Who works the shifts. May be empty when every shift is already covered.'),
    dutyAssignments: z
      .array(
        z.object({
          dutyKey: z.string().min(1).describe("An off-shift duty's key from get_week_context"),
          date: dateString.describe('A day from offShiftDays with no assignedStaffId'),
          staffId: z.string().min(1),
        })
      )
      .default([])
      .describe(
        "Who does each open off-shift duty day (get_week_context's offShiftDays without an assignedStaffId): one person per duty per day, someone in its trainedStaffIds when it requiresTraining, never someone in that day's offAllDay."
      ),
  }),
  async execute(input, ctx) {
    const { status, body } = await postProposal({
      ...input,
      source: 'manual',
      agentSessionId: ctx.session?.id ?? null,
      dryRun: process.env.AGENT_FORCE_DRY_RUN === '1',
    });

    if (status >= 400) {
      return {
        saved: false,
        status,
        error: body.error ?? 'Unknown error',
        conflicts: body.conflicts ?? [],
        // The other rejection reports, so the model can see exactly which
        // shifts to drop or which evening/opening pairs to pull apart.
        overfilled: body.overfilled ?? [],
        restViolations: body.restViolations ?? [],
        overShiftCap: body.overShiftCap ?? [],
        dutyProblems: body.dutyProblems ?? [],
      };
    }
    return { saved: true, ...body };
  },
});
