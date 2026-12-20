// Pyre Agent's artifacts: pages it builds for the person out of HTML, CSS
// and JavaScript when an answer needs more than the chat's markdown: a
// dashboard, a document, a plan, a tracker. The chat draws each one under
// the answer that made it, in a sandboxed frame; the person keeps it, opens
// it beside any page or as a full page, and shares it.
//
// Everything goes through the integrations app's /api/agent/pyre as the
// person in the conversation (./boards callPyre), which owns the store, who
// may open what, and the reads a page may make. A page has no network: its
// live data comes from pyre.read(source, input), answered by that app with
// the access of whoever is looking at the page, never its owner's.
// readArtifactData makes the same read as the person here, so the page's
// script can be written against what it will really get.

import type { KnowledgeScope } from '../role';
import { callPyre } from './boards';

/**
 * The reads a page may make, each with the tool that makes the same read in
 * a conversation (same input, same result), so its description there is the
 * reference. The integrations app holds the authoritative list
 * (lib/pyre-agent/artifact-data) and refuses anything else.
 */
export const ARTIFACT_SOURCES: Record<string, string> = {
  business_overview:
    'revenue, labor and operating costs, profit, attendance, occupancy, members; input { group: day | week | month, start, end } (the Business page; default the last eight weeks by week)',
  goals: 'get_goals_and_boards',
  board: 'read_board',
  cards: 'find_cards',
  inventory: 'get_inventory',
  inventory_orders: 'get_inventory_orders',
  schedule_timesheet: 'get_timesheet (hours and pay by week and person)',
  schedule_requests: 'get_schedule_requests',
  schedule_availability: 'get_availability',
  schedule_duties: 'get_duties',
  schedule_changes: 'get_schedule_changes',
  schedule_opening_hours: 'get_opening_hours',
  schedule_lint: 'get_schedule_lint',
  find_a_time: 'find_a_time',
  checklist_runs: 'get_checklist_runs',
  guest_sessions: 'get_guest_sessions',
  guest_checkins: 'get_guest_checkins',
  guest_profile: 'get_guest_profile',
  lost_found: 'get_lost_found',
  suggestions: 'get_suggestions',
  my_notifications: 'get_my_notifications',
  campaigns: 'get_campaigns',
  campaign_performance: 'get_campaign_performance',
  email_stats: 'get_email_stats',
  journeys: 'get_journeys',
  journey: 'read_journey',
  newsletters: 'get_newsletters',
  newsletter: 'read_newsletter',
  email_templates: 'get_email_templates',
  messages: 'get_messages',
  message: 'read_message',
};

const SOURCE_LIST = Object.entries(ARTIFACT_SOURCES)
  .map(([source, about]) => `${source} (${about})`)
  .join('; ');

/** How to write a page, for the create tool's description. */
export const ARTIFACT_AUTHORING = [
  'html is the body of the page: markup, <style> and <script> inline, no <html> or <head>. It runs in a sandboxed frame with no network at all: no fetch, no outside scripts, stylesheets, fonts or images (inline SVG and data: images work). Everything it shows it carries or reads through pyre.read.',
  'The frame already has the dashboard look (dark background, cream text, gold accent; CSS variables --pyre-gold, --pyre-sage, --pyre-red, --pyre-blue, --muted, --line) and these classes: .grid (responsive tiles), .card, .stat with .label .value .delta inside, .up .down .gold .muted, .pill, .row, .doc (a readable column for documents), td.num. Write for a phone and a desk: no fixed widths.',
  'window.pyre: read(source, input) returns a promise of the data and rejects with a plain message when the viewer lacks the page (show that message where the data would go); live(fn, { every: seconds }) runs fn now, again on that interval (60 by default, 15 at least) and when the viewer presses Refresh: put every read and its rendering inside it; chart(elementOrSelector, { type: "bar" | "line", labels, series: [{ name, values }], format: "number" | "currency" | "percent" }); format.number, format.currency, format.percent, format.date.',
  `Sources for pyre.read, each returning what the named tool returns for the same input: ${SOURCE_LIST}.`,
  'Reads are made as whoever is looking at the page, so a shared dashboard shows each person their own access. Never write names, numbers or rows you read with your tools into a page that could read them live: someone it is shared with may not be allowed to see them. Anything else (shift notes, the water log, SOPs, shifts day by day, the web) has no live source: write it into the page as of today, and say on the page when it was written.',
  'Links to dashboard pages (/admin/...) open them; other links ask the viewer first.',
].join('\n');

const NO_SESSION = { error: 'No session to make the artifact in.' };

export async function createArtifact(
  scope: KnowledgeScope,
  sessionId: string | null,
  input: Record<string, unknown>
) {
  if (!sessionId) return NO_SESSION;
  const result = await callPyre(scope, sessionId, 'artifact_create', input);
  if ('error' in result) return result;
  return {
    ...result,
    note: 'It is drawn in the chat under your answer, so do not repeat its contents: say in a sentence or two what it shows. You cannot see it rendered. Link it with the url above. It lives in this conversation until the person presses Keep (or you pass save: true because they asked to keep it); only a kept one can be shared, which they do from the artifact itself.',
  };
}

export async function updateArtifact(
  scope: KnowledgeScope,
  sessionId: string | null,
  input: Record<string, unknown>
) {
  const result = await callPyre(scope, sessionId, 'artifact_update', input);
  if ('error' in result) return result;
  return {
    ...result,
    note: 'Changed: every open copy redraws, for the people it is shared with too. Say what changed in a sentence.',
  };
}

export function readArtifact(scope: KnowledgeScope, id: string, signal?: AbortSignal) {
  return callPyre(scope, null, 'artifact_get', { id }, signal);
}

export function listArtifacts(
  scope: KnowledgeScope,
  sessionId: string | null,
  signal?: AbortSignal
) {
  return callPyre(scope, sessionId, 'artifacts', {}, signal);
}

/** One read a page could make, as the person: what pyre.read(source, input) will hand the page. */
export function readArtifactData(
  scope: KnowledgeScope,
  input: { source: string; input?: Record<string, unknown> },
  signal?: AbortSignal
) {
  if (!(input.source in ARTIFACT_SOURCES)) {
    return Promise.resolve({
      error: `source must be one of: ${Object.keys(ARTIFACT_SOURCES).join(', ')}`,
    });
  }
  return callPyre(
    scope,
    null,
    'artifact_data',
    { source: input.source, input: input.input ?? {} },
    signal
  );
}
