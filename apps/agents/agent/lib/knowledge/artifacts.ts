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
// the access of the artifact's owner, whoever is looking at the page: sharing
// an artifact shares what it shows. readArtifactData makes the same read as
// the person here (who will own it), so the page's script can be written
// against what it will really get.

import type { KnowledgeScope } from '../role';
import { callPyre, type MemoryKind, type ProposalKind } from './boards';

/**
 * The reads a page may make, each with the tool that makes the same read in
 * a conversation (same input, same result), so its description there is the
 * reference. The integrations app holds the authoritative list
 * (lib/pyre-agent/artifact-data) and refuses anything else.
 */
export const ARTIFACT_SOURCES: Record<string, string> = {
  business_overview:
    'get_business_numbers (revenue, labor and operating costs, profit, attendance, occupancy, members by day, week or month)',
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
  segments: 'get_segments (each segment with how many it holds, and the list by status; the people themselves have no source)',
  messages: 'get_messages',
  message: 'read_message',
  shifts:
    'every confirmed shift in a window with its crew (names, duties, hours), open spots, who is on call, hours per person, open sub requests; input { from, to, limit } (the Schedule page; like get_shifts with who: "everyone", without the "my" fields)',
  staff: 'the roster: names, who leads shifts, who is active (the Schedule page)',
  stripe:
    'query_stripe (admins only); input { summary: { from, to, groupBy } } for totals in dollars, or { path, query, from, to, pages, fields, expand } for single payments, payouts and so on in cents (divide by 100). A viewer who is not an admin gets summary only: a path read rejects for them, so keep each path read in its own part of the page with its message, and build a page meant for sharing on summary alone. Answers are kept for five minutes, asOf says when they were read: pass every: 300 to live, and show asOf. Work out from and to in the script (today in America/New_York), so the page moves with the calendar; show incomplete and testMode when they come back',
  shift_notes: 'get_shift_notes; input { from, to, limit }; author is a name',
  water_log: 'get_water_log; input { tub, days, limit }',
  incidents:
    'the incident log: reference, status, category, severity, when, area; input { from, to, limit }, or { reference } for one report in full as read_incident returns it (never the people involved)',
  sops: 'the SOP library as list_sops returns it, or { slug } for one document with its markdown',
};

/**
 * The changes a page may make (pyre.write), each with the propose tool that
 * takes the same input. The integrations app replays them through the
 * dashboard's routes as the person LOOKING at the page, under their own
 * grants, confirmed by them unless their auto-approve covers the kind.
 * Not memories: what Pyre Agent remembers is changed from the chat or the
 * settings page only.
 */
export const ARTIFACT_WRITES: Record<Exclude<ProposalKind, MemoryKind>, string> = {
  'board_card.create': 'propose_card',
  'board_card.update': 'propose_card_update',
  'board_card.comment': 'propose_comment',
  'board.create': 'propose_board',
  'goal_kpi.measure': 'propose_kpi_measurement',
  'board_section.change': 'propose_board_sections',
  'inventory.update': 'propose_inventory_update',
  'inventory.create': 'propose_inventory_item',
  'inventory_order.create': 'propose_inventory_order',
  'inventory_order.update': 'propose_inventory_order_update',
  'inventory_order.receive': 'propose_inventory_order_receipt',
  'schedule.review': 'propose_schedule_review',
  'opening_hours.change': 'propose_opening_hours',
  'schedule_shift.create': 'propose_shifts',
  'schedule_crew.change': 'propose_shift_crew',
  'schedule_request.decide': 'propose_request_decisions',
  'schedule_availability.change': 'propose_availability',
  'newsletter_section.change': 'propose_newsletter_sections',
  'journey_section.change': 'propose_journey_sections',
  'email_template_section.change': 'propose_template_sections',
  'email_template.create': 'propose_new_template',
  'email_template.change': 'propose_template_change',
  'subscriber.add': 'propose_new_subscribers',
  'subscriber.change': 'propose_subscriber_change',
  'subscriber.unsubscribe': 'propose_unsubscribe',
  'segment.create': 'propose_new_segment',
  'segment.change': 'propose_segment_change',
  'segment.remove': 'propose_segment_removal',
};

const WRITE_LIST = Object.entries(ARTIFACT_WRITES)
  .map(([kind, tool]) => `${kind} (${tool})`)
  .join('; ');

const SOURCE_LIST = Object.entries(ARTIFACT_SOURCES)
  .map(([source, about]) => `${source} (${about})`)
  .join('; ');

/** How to write a page, for the create tool's description. */
export const ARTIFACT_AUTHORING = [
  'html is the body of the page: markup, <style> and <script> inline, no <html> or <head>. It runs in a sandboxed frame with no network at all: no fetch, no outside scripts, stylesheets, fonts or images (inline SVG and data: images work). Everything it shows it carries or reads through pyre.read.',
  'The frame already has the dashboard look (dark background, cream text, gold accent; CSS variables --pyre-gold, --pyre-sage, --pyre-red, --pyre-blue, --muted, --line) and these classes: .grid (responsive tiles), .card, .stat with .label .value .delta inside, .up .down .gold .muted, .pill, .row, .doc (a readable column for documents), td.num. Write for a phone and a desk: no fixed widths.',
  'window.pyre: read(source, input) returns a promise of the data and rejects with a plain message when the read is refused (show that message where the data would go); live(fn, { every: seconds }) runs fn now, again on that interval (60 by default, 15 at least) and when the viewer presses Refresh: put every read and its rendering inside it; chart(elementOrSelector, { type: "bar" | "line", labels, series: [{ name, values }], format: "number" | "currency" | "money" | "percent" }); format.number, format.currency (whole dollars), format.money (dollars and cents), format.percent, format.date.',
  `Sources for pyre.read, each returning what the named tool returns for the same input: ${SOURCE_LIST}.`,
  'Reads are made with the access of the person you are building it for (its owner), whoever looks at it later: everyone they share it with sees everything it shows. A page may read only the sources its own text names, so write each source name out as a plain string in the script, never built from parts. Read data live where it can change, so the page is current each time it is opened; what has no source (the web, a file they attached) is written into the page as of today, with the date on the page.',
  'Markdown: a document is easiest written as markdown. Put it in <script type="text/markdown">...</script> anywhere in html and it is drawn in place: headings (# to ####), paragraphs, bold, italic, strikethrough, inline code and fenced code, links, quotes, tables, bullet and numbered lists (nest with two spaces), and task lists. Start its lines at the left margin, and never write </script> inside it. A task list ("- [ ] Order towels", "- [x] Book the plumber") draws real checkboxes: the owner ticks them on the page and each tick is saved into the artifact itself as [x], for everyone it is shared with (who see the boxes but cannot tick them) and for you: read_artifact shows what is ticked, and update_artifact edits can add, reword, tick or clear tasks. Use it for checklists, plans with steps, agendas and trackers. Markup and markdown mix: several markdown blocks can sit between cards and charts. pyre.markdown(elementOrSelector, text) draws markdown a script built (from a read, say); checkboxes drawn that way are not saved.',
  `Changing data from the page: pyre.write(kind, input) makes one change and returns a promise of { label, href, warning } once it is made, or rejects with a plain message (refused, or "Cancelled" when the viewer said no): show that message next to what they pressed. Kinds, each taking the same input as the propose tool named (without rationale): ${WRITE_LIST}. Use it for a view people work from: a task list whose cards can be moved, re-dated, assigned or commented on (ids from the cards or board source), a count sheet for the inventory. It runs as the person looking at the page, with their own access, not the owner's, so a change they could not make on the dashboard is refused; and unless their auto-approve covers that kind they confirm each change in a box under the page first. Call it only from something the viewer presses, never on load or on a timer. Like the sources, a page may make only the kinds its own text names, so write each kind out as a plain string ("board_card.update"). After a change goes, live() renders run again, so read data inside live().`,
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
