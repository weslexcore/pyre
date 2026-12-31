// The assistant's trail for one question: what it said to itself between
// tool calls and each tool it called, with the call's input and result. The
// Ask island builds it live from the reduced event stream (stream.ts) and
// keeps it beside the answer so a reader can open any step; the agent
// writes the same shape to knowledge_queries.trail so a reopened
// conversation shows it too (apps/agents/agent/lib/knowledge/audit.ts).
// Client-bundle-safe: types and pure helpers only.

/** One step of the trail, in the order it happened. */
export type TrailStep =
  /** Narration the assistant wrote before calling a tool ("Let me check the water log…"). */
  | { kind: 'thought'; text: string }
  /** One tool call, from request through result. */
  | {
      kind: 'tool';
      callId: string;
      tool: string;
      input: Record<string, unknown>;
      status: 'running' | 'completed' | 'failed';
      /** The tool's output, serialised and capped; absent while running. */
      output?: string;
      /** Failure detail when status is 'failed'. */
      error?: string;
    };

export type TrailToolStep = Extract<TrailStep, { kind: 'tool' }>;

/** Tool outputs longer than this are cut for the trail; the model still saw the whole thing. */
export const TRAIL_OUTPUT_MAX_LENGTH = 6000;

/** What each knowledge tool is doing, as the trail names it. */
export const TOOL_LABELS: Record<string, string> = {
  search_knowledge_base: 'Searched',
  list_sops: 'Browsed the library',
  read_sop: 'Read',
  get_water_log: 'Read the water log',
  get_shift_notes: 'Read shift notes',
  read_incident: 'Read incident',
  get_shifts: 'Read the schedule',
  get_goals_and_boards: 'Read the goals and boards',
  read_board: 'Read board',
  find_cards: 'Searched cards',
  propose_card: 'Proposed a task',
  propose_card_update: 'Proposed a task change',
  propose_comment: 'Proposed a comment',
  propose_board: 'Proposed a board',
  propose_kpi_measurement: 'Proposed a KPI reading',
  get_schedule_draft: 'Read the schedule draft',
  draft_schedule: 'Started a schedule draft',
  revise_schedule_draft: 'Asked for draft changes',
  propose_schedule_review: 'Proposed a draft confirmation',
  get_opening_hours: 'Read the opening hours',
  propose_opening_hours: 'Proposed an opening hours change',
  propose_shifts: 'Proposed new shifts',
  propose_shift_crew: 'Proposed a crew change',
  propose_request_decisions: 'Proposed request decisions',
  propose_availability: 'Proposed time off or preferences',
  propose_newsletter_sections: 'Proposed a newsletter arrangement',
  propose_journey_sections: 'Proposed a journey arrangement',
  propose_template_sections: 'Proposed a template arrangement',
  propose_new_template: 'Proposed an email template',
  propose_template_change: 'Proposed a template change',
  get_subscribers: 'Looked at the mailing list',
  get_segments: 'Looked at the segments',
  propose_new_subscribers: 'Proposed new subscribers',
  propose_subscriber_change: 'Proposed a subscriber change',
  propose_unsubscribe: 'Proposed unsubscribing',
  propose_new_segment: 'Proposed a segment',
  propose_segment_change: 'Proposed a segment change',
  propose_segment_removal: 'Proposed deleting a segment',
  find_photos: 'Looked for photos',
  look_at_media: 'Looked at a file',
  search_web: 'Searched the web',
  read_web_page: 'Read a web page',
  list_pages: 'Looked up the pages',
  open_page: 'Opened',
  delegate: 'Got help with',
  load_skill: 'Read the guide for',
  create_artifact: 'Built',
  update_artifact: 'Changed',
  read_artifact: 'Read an artifact',
  list_artifacts: 'Looked up the artifacts',
  list_routines: 'Looked up the routines',
  read_artifact_data: 'Tried a data read',
  get_business_numbers: 'Read the business numbers',
};

/** The same tools, present tense, for the line shown while one runs. */
export const TOOL_ACTIVITY_LABELS: Record<string, string> = {
  search_knowledge_base: 'Searching the knowledge base',
  list_sops: 'Browsing the library',
  read_sop: 'Reading a document',
  get_water_log: 'Reading the water log',
  get_shift_notes: 'Reading shift notes',
  read_incident: 'Reading an incident report',
  get_shifts: 'Reading the schedule',
  get_goals_and_boards: 'Reading the goals and boards',
  read_board: 'Reading a board',
  find_cards: 'Searching cards',
  propose_card: 'Drafting a task',
  propose_card_update: 'Drafting a task change',
  propose_comment: 'Drafting a comment',
  propose_board: 'Drafting a board',
  propose_kpi_measurement: 'Drafting a KPI reading',
  get_schedule_draft: 'Reading the schedule draft',
  draft_schedule: 'Starting a schedule draft',
  revise_schedule_draft: 'Asking for draft changes',
  propose_schedule_review: 'Preparing a draft confirmation',
  get_opening_hours: 'Reading the opening hours',
  propose_opening_hours: 'Preparing an opening hours change',
  propose_shifts: 'Preparing new shifts',
  propose_shift_crew: 'Preparing a crew change',
  propose_request_decisions: 'Preparing request decisions',
  propose_availability: 'Preparing time off or preferences',
  propose_newsletter_sections: 'Arranging the newsletters',
  propose_journey_sections: 'Arranging the journeys',
  propose_template_sections: 'Arranging the templates',
  propose_new_template: 'Writing an email template',
  propose_template_change: 'Changing an email template',
  get_subscribers: 'Looking at the mailing list',
  get_segments: 'Looking at the segments',
  propose_new_subscribers: 'Preparing new subscribers',
  propose_subscriber_change: 'Preparing a subscriber change',
  propose_unsubscribe: 'Preparing to unsubscribe',
  propose_new_segment: 'Putting a segment together',
  propose_segment_change: 'Preparing a segment change',
  propose_segment_removal: 'Preparing to delete a segment',
  find_photos: 'Looking for photos',
  look_at_media: 'Looking at a file',
  search_web: 'Searching the web',
  read_web_page: 'Reading a web page',
  list_pages: 'Finding the page',
  open_page: 'Opening a page',
  delegate: 'Working on several parts at once',
  load_skill: 'Reading how to do this',
  create_artifact: 'Building an artifact',
  update_artifact: 'Changing an artifact',
  read_artifact: 'Reading an artifact',
  list_artifacts: 'Looking up the artifacts',
  list_routines: 'Looking up the routines',
  read_artifact_data: 'Trying a data read',
  get_business_numbers: 'Reading the business numbers',
};

/** A tool's output as one string for the trail, cut to the cap with a marker. */
export function serializeToolOutput(output: unknown): string {
  const text =
    typeof output === 'string'
      ? output
      : output === undefined
        ? ''
        : (() => {
            try {
              return JSON.stringify(output, null, 2) ?? '';
            } catch {
              return String(output);
            }
          })();
  return text.length > TRAIL_OUTPUT_MAX_LENGTH
    ? `${text.slice(0, TRAIL_OUTPUT_MAX_LENGTH)}\n… (cut, ${text.length - TRAIL_OUTPUT_MAX_LENGTH} more characters)`
    : text;
}

/** A tool call as one readable line: what it did and the key argument. */
export function describeToolCall(call: { tool: string; input: Record<string, unknown> }): string {
  const label = TOOL_LABELS[call.tool] ?? call.tool;
  const { input } = call;
  const arg = keyArgument(input) ?? (Object.keys(input).length > 0 ? JSON.stringify(input) : '');
  return arg ? `${label} ${arg}` : label;
}

/**
 * The same call in plain words, for its row in the trail: no raw tool name
 * and no JSON, which are there once the row is opened.
 */
export function plainToolCall(call: { tool: string; input: Record<string, unknown> }): string {
  const words = call.tool.replace(/_/g, ' ');
  const label = TOOL_LABELS[call.tool] ?? words.charAt(0).toUpperCase() + words.slice(1);
  // The result names the page; its address within the dashboard says little.
  if (call.tool === 'open_page') return 'Opened a page';
  const arg = keyArgument(call.input);
  return arg ? `${label} ${arg}` : label;
}

/** The one argument that says what a call was about, when it has one. */
function keyArgument(input: Record<string, unknown>): string | null {
  if (typeof input.query === 'string') return `"${input.query}"`;
  if (typeof input.slug === 'string') {
    return `${input.slug}${typeof input.section === 'string' ? `#${input.section}` : ''}`;
  }
  if (typeof input.reference === 'string') return input.reference;
  if (typeof input.url === 'string') return webAddress(input.url);
  if (typeof input.title === 'string') return `"${input.title}"`;
  if (typeof input.name === 'string') return `"${input.name}"`;
  if (typeof input.skill === 'string') return input.skill;
  // Work handed to helpers: what each was asked to do.
  if (Array.isArray(input.tasks)) {
    const titles = input.tasks
      .map((task) => (task as { title?: unknown } | null)?.title)
      .filter((title) => typeof title === 'string');
    if (titles.length > 0) return titles.join(', ');
  }
  return null;
}

/** A web address as a short label: the site and the start of the path. */
function webAddress(url: string): string {
  try {
    const { hostname, pathname } = new URL(url);
    const path = pathname === '/' ? '' : pathname;
    return `${hostname.replace(/^www\./, '')}${path.length > 40 ? `${path.slice(0, 40)}…` : path}`;
  } catch {
    return url.slice(0, 60);
  }
}

/** The parsed output of a step, when it was JSON. */
function parsedOutput(step: TrailToolStep): Record<string, unknown> | null {
  if (!step.output) return null;
  try {
    const value = JSON.parse(step.output) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * A few words on how a tool call went, for its row in the trail: hit
 * counts for searches, the document title for reads, the error otherwise.
 */
export function summarizeToolResult(step: TrailToolStep): string {
  if (step.status === 'running') return 'running';
  if (step.status === 'failed') return step.error ? `failed: ${step.error}` : 'failed';
  const out = parsedOutput(step);
  if (!out) return step.output ? 'done' : 'no output';
  if (typeof out.error === 'string' && out.error) return out.error;
  switch (step.tool) {
    case 'search_knowledge_base': {
      const count = typeof out.count === 'number' ? out.count : null;
      return count === null ? 'done' : count === 1 ? '1 hit' : `${count} hits`;
    }
    case 'list_sops': {
      const count = typeof out.count === 'number' ? out.count : null;
      return count === null ? 'done' : `${count} document${count === 1 ? '' : 's'}`;
    }
    case 'read_sop': {
      const title = typeof out.title === 'string' ? out.title : null;
      const section =
        out.section && typeof out.section === 'object'
          ? (out.section as { heading?: unknown }).heading
          : null;
      if (!title) return 'done';
      return typeof section === 'string' ? `${title} › ${section}` : title;
    }
    case 'read_incident':
      return typeof out.reference === 'string' ? out.reference : 'done';
    case 'get_goals_and_boards': {
      const goals = Array.isArray(out.goals) ? out.goals.length : null;
      const boards = Array.isArray(out.boards) ? out.boards.length : null;
      return goals === null
        ? 'done'
        : `${goals} goal${goals === 1 ? '' : 's'}, ${boards ?? 0} board${boards === 1 ? '' : 's'}`;
    }
    case 'read_board': {
      const board = out.board as { name?: unknown } | undefined;
      const cards = Array.isArray(out.cards) ? out.cards.length : null;
      return typeof board?.name === 'string'
        ? `${board.name}${cards === null ? '' : `, ${cards} card${cards === 1 ? '' : 's'}`}`
        : 'done';
    }
    case 'find_cards': {
      const count = typeof out.count === 'number' ? out.count : null;
      return count === null ? 'done' : `${count} card${count === 1 ? '' : 's'}`;
    }
    case 'get_shifts': {
      const count = typeof out.count === 'number' ? out.count : null;
      const window = out.window as { from?: unknown; to?: unknown } | undefined;
      const range =
        window && typeof window.from === 'string' && typeof window.to === 'string'
          ? ` ${window.from} to ${window.to}`
          : '';
      return count === null ? 'done' : `${count} shift${count === 1 ? '' : 's'}${range}`;
    }
    case 'get_schedule_draft': {
      const draft = out.draft as { items?: unknown } | null | undefined;
      if (out.inProgress) return 'still being drafted';
      if (!draft) return 'no open draft';
      const items = Array.isArray(draft.items) ? draft.items.length : 0;
      return `${items} draft item${items === 1 ? '' : 's'}`;
    }
    case 'search_web': {
      const count = typeof out.count === 'number' ? out.count : null;
      return count === null ? 'done' : count === 1 ? '1 result' : `${count} results`;
    }
    case 'find_photos': {
      const count = typeof out.count === 'number' ? out.count : null;
      return count === null ? 'done' : count === 1 ? '1 photo' : `${count} photos`;
    }
    case 'look_at_media':
      return typeof out.fileName === 'string' && out.fileName ? out.fileName : 'done';
    case 'read_web_page': {
      if (out.kind === 'image') return 'a photo';
      if (out.kind === 'pdf') {
        return typeof out.pages === 'string' && typeof out.totalPages === 'number'
          ? `PDF, pages ${out.pages} of ${out.totalPages}`
          : 'PDF';
      }
      return typeof out.title === 'string' && out.title ? out.title : 'done';
    }
    case 'create_artifact':
    case 'update_artifact': {
      const artifact = out.artifact as { title?: unknown } | undefined;
      return typeof artifact?.title === 'string' && artifact.title ? artifact.title : 'done';
    }
    case 'open_page': {
      const page = out.open as { title?: unknown } | undefined;
      return typeof page?.title === 'string' && page.title ? page.title : 'done';
    }
    case 'delegate': {
      const reports = Array.isArray(out.reports) ? (out.reports as { error?: unknown }[]) : null;
      if (!reports) return 'done';
      const failed = reports.filter((report) => typeof report?.error === 'string').length;
      const count = `${reports.length} helper${reports.length === 1 ? '' : 's'}`;
      return failed > 0 ? `${count}, ${failed} did not finish` : count;
    }
    case 'draft_schedule':
    case 'revise_schedule_draft':
      return out.started === true && typeof out.weekStart === 'string'
        ? `week of ${out.weekStart}`
        : 'done';
    default: {
      const proposal = out.proposal as { summary?: unknown } | undefined;
      if (typeof proposal?.summary === 'string') return proposal.summary;
      const rows = Array.isArray(out.entries)
        ? out.entries.length
        : Array.isArray(out.notes)
          ? out.notes.length
          : Array.isArray(out.rows)
            ? out.rows.length
            : typeof out.count === 'number'
              ? out.count
              : null;
      return rows === null ? 'done' : `${rows} ${rows === 1 ? 'entry' : 'entries'}`;
    }
  }
}

/** The finished trail's one line. What the steps were is behind the click. */
export function summarizeTrail(steps: TrailStep[]): string {
  return `Worked through ${steps.length} ${steps.length === 1 ? 'step' : 'steps'}`;
}

/** Is this a trail step as the audit log or the stream would produce it? */
export function isTrailStep(value: unknown): value is TrailStep {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  if (v.kind === 'thought') return typeof v.text === 'string';
  if (v.kind === 'tool') {
    return (
      typeof v.callId === 'string' &&
      typeof v.tool === 'string' &&
      !!v.input &&
      typeof v.input === 'object' &&
      (v.status === 'running' || v.status === 'completed' || v.status === 'failed')
    );
  }
  return false;
}

/** The trail column of a log row, tolerant of anything that is not a well-formed step. */
export function trailFromJson(value: unknown): TrailStep[] {
  return Array.isArray(value) ? value.filter(isTrailStep) : [];
}

/** Append a tool call to the trail (or, when its call id is already there, leave it alone). */
export function trailWithCalls(
  steps: TrailStep[],
  calls: Array<{ callId: string; tool: string; input: Record<string, unknown> }>
): TrailStep[] {
  const known = new Set(steps.map((s) => (s.kind === 'tool' ? s.callId : '')));
  const added = calls
    .filter((c) => !known.has(c.callId))
    .map<TrailStep>((c) => ({ kind: 'tool', ...c, status: 'running' }));
  return added.length > 0 ? [...steps, ...added] : steps;
}

/** Record a tool call's result on its step. A result for an unknown call is dropped. */
export function trailWithResult(
  steps: TrailStep[],
  result: { callId: string; status: 'completed' | 'failed'; output?: string; error?: string }
): TrailStep[] {
  return steps.map((s) =>
    s.kind === 'tool' && s.callId === result.callId
      ? {
          ...s,
          status: result.status,
          ...(result.output !== undefined ? { output: result.output } : {}),
          ...(result.error ? { error: result.error } : {}),
        }
      : s
  );
}

/** Append narration, skipping blanks. */
export function trailWithThought(steps: TrailStep[], text: string): TrailStep[] {
  const trimmed = text.trim();
  return trimmed ? [...steps, { kind: 'thought', text: trimmed }] : steps;
}
