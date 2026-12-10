// Pyre Agent's granular schedule reads, beside get_shifts (./schedule): the
// requests people make (to work a shift, for a sub, to swap, to change their
// hours), availability (time off and shift preferences), duties (the
// catalog, who is trained, who does each off-shift duty), the timesheet
// (hours by week, stipends, pay), and the change log. One tool per slice, so
// a question pulls in only what it needs and the context stays useful.
//
// All of it goes through the integrations app's /api/agent/pyre as the
// person in the conversation (./boards callPyre), which resolves their
// grants on every call and applies the dashboard's own visibility: an
// employee sees what the board shows them (their own requests, time off and
// hours, plus open subs and duties, which are everyone's), a schedule
// manager sees everyone's, pay needs timesheet access, and the change log
// its own grant. Nothing here writes: requests, time off and hours changes
// are made on /admin/schedule.

import type { KnowledgeScope } from '../role';
import { callPyre } from './boards';

export interface ScheduleWindow {
  /** A name, "me", or omitted for everyone the person may see. */
  person?: string;
  from?: string;
  to?: string;
}

export interface ScheduleRequestsQuery extends ScheduleWindow {
  type?: 'shift' | 'sub' | 'swap' | 'hours' | 'all';
  status?: 'open' | 'decided' | 'all';
  limit?: number;
}

export interface ScheduleChangesQuery {
  entityType?: string;
  query?: string;
  from?: string;
  to?: string;
  limit?: number;
}

export function getScheduleRequests(
  scope: KnowledgeScope,
  input: ScheduleRequestsQuery,
  signal?: AbortSignal
) {
  return callPyre(scope, null, 'schedule_requests', { ...input }, signal);
}

export function getAvailability(
  scope: KnowledgeScope,
  input: ScheduleWindow,
  signal?: AbortSignal
) {
  return callPyre(scope, null, 'schedule_availability', { ...input }, signal);
}

export function getDuties(
  scope: KnowledgeScope,
  input: ScheduleWindow,
  signal?: AbortSignal
) {
  return callPyre(scope, null, 'schedule_duties', { ...input }, signal);
}

export function getTimesheet(
  scope: KnowledgeScope,
  input: ScheduleWindow,
  signal?: AbortSignal
) {
  return callPyre(scope, null, 'schedule_timesheet', { ...input }, signal);
}

export function getScheduleChanges(
  scope: KnowledgeScope,
  input: ScheduleChangesQuery,
  signal?: AbortSignal
) {
  return callPyre(scope, null, 'schedule_changes', { ...input }, signal);
}
