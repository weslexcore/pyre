// Pyre Agent's changes to the live staff schedule: who is on a shift and the
// duties they hold, decisions on the requests people make (shift requests,
// hours changes, sub requests, swap offers), and time off and shift
// preferences. Each is a proposal: it goes through the integrations app's
// /api/agent/pyre as the person in the conversation, which checks it against
// their live grants and the schedule as it stands, and stores it pending.
// Nothing changes until the person presses Apply in the chat, and then the
// dashboard's own routes run as them, so the change log, the emails and the
// notifications are the ones a click on /admin/schedule would make.
//
// Crew changes need schedule:manage. The other two need only the Schedule
// page: an employee withdraws their own asks, takes an open sub, answers
// swaps offered to them, and enters their own time off and preferences; a
// manager does all of it for anyone. This agent never writes the schedule.

import type { KnowledgeScope } from '../role';
import { propose } from './boards';

export function proposeShiftCrew(
  scope: KnowledgeScope,
  sessionId: string | null,
  input: Record<string, unknown>
) {
  return propose(scope, sessionId, 'schedule_crew.change', input);
}

export function proposeRequestDecisions(
  scope: KnowledgeScope,
  sessionId: string | null,
  input: Record<string, unknown>
) {
  return propose(scope, sessionId, 'schedule_request.decide', input);
}

export function proposeAvailability(
  scope: KnowledgeScope,
  sessionId: string | null,
  input: Record<string, unknown>
) {
  return propose(scope, sessionId, 'schedule_availability.change', input);
}
