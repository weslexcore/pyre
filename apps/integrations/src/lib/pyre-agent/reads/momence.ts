// Pyre Agent's direct read of the Momence host API: reports, sessions and
// their bookings, appointments, guests, memberships, sales and payments,
// whatever a question needs that the dashboard's own reads do not shape.
// pyre-agents holds no Momence credentials (apps/agents/AGENTS.md), so the
// agent's query_momence tool names an endpoint and its query, and this read
// makes the call with the host token (lib/momence/host-api).
//
// What keeps it a read:
//   - GET only, and only the paths in MOMENCE_ENDPOINTS. Nothing that books,
//     cancels, checks in, tags, charges or edits is reachable. The one POST
//     is POST /host/members/list, Momence's member search, which changes
//     nothing.
//   - Report runs (POST /host/reports) are not a path: `report` starts one
//     total-sales run through createReportRun, at most REPORT_RUNS_PER_DAY a
//     day, because Momence allows 100 creations a day and the nightly
//     business-report sync needs its share.
//   - Admins only: the API returns every guest's purchases and visits.
//   - Contact details, addresses, birthdays and anything named like a
//     secret are withheld from what comes back (./api-result), and an email
//     address written inside any text is masked, so the agent's rule of
//     never returning emails, phone numbers or tokens holds here too.
//   - What comes back is cut to MAX_RESULT_CHARS, saying so, so one call
//     cannot flood the conversation.
//
// The agent's tool description (apps/agents agent/lib/knowledge/momence.ts)
// is the endpoint reference the model reads; momence.test.ts here and
// tests/momence.test.ts there pin both lists to the same paths.
// Server-only.

import { getRedis } from '@pyre/webhook-core';
import { MomenceApiError, momenceRequest } from '@/lib/momence/host-api';
import { createReportRun, getReportRun, ReportUnavailableError } from '@/lib/momence/reports';
import { easternDay, fitResult, parseFields, project, withhold } from './api-result';
import type { AgentRead, ReadError } from './types';

/** One endpoint the agent may call. `{id}` stands for a numeric id. */
export interface MomenceEndpoint {
  method: 'GET' | 'POST';
  path: string;
  /** Paged list: page and pageSize are required by Momence, so defaults are added. */
  list: boolean;
}

export const MOMENCE_ENDPOINTS: readonly MomenceEndpoint[] = [
  { method: 'GET', path: '/host/sessions', list: true },
  { method: 'GET', path: '/host/sessions/{id}', list: false },
  { method: 'GET', path: '/host/sessions/{id}/bookings', list: true },
  { method: 'GET', path: '/host/sessions/{id}/waitlist/bookings', list: true },
  { method: 'GET', path: '/host/appointments/reservations', list: true },
  { method: 'GET', path: '/host/members', list: true },
  { method: 'POST', path: '/host/members/list', list: true },
  { method: 'GET', path: '/host/members/{id}', list: false },
  { method: 'GET', path: '/host/members/{id}/sessions', list: true },
  { method: 'GET', path: '/host/members/{id}/bought-memberships', list: true },
  { method: 'GET', path: '/host/members/{id}/bought-memberships/active', list: true },
  { method: 'GET', path: '/host/memberships', list: true },
  { method: 'GET', path: '/host/sales', list: true },
  { method: 'GET', path: '/host/payment-transactions/{id}', list: false },
  { method: 'GET', path: '/host/tags', list: true },
  { method: 'GET', path: '/host/reports/{id}', list: false },
];

export const DEFAULT_PAGE_SIZE = 25;
export const MAX_PAGE_SIZE = 100;
export const MAX_PAGES = 10;
export const REPORT_RUNS_PER_DAY = 10;
const REPORT_POLLS = 4;
const REPORT_POLL_MS = 2_000;

// --- Input ---

export interface MomenceQuery {
  endpoint: MomenceEndpoint;
  /** The concrete path, ids filled in. */
  path: string;
  query: Record<string, string>;
  body: Record<string, unknown> | null;
  pages: number;
  fields: string[] | null;
  /** /host/sales only: keep sales on these Eastern days, walking newest-first. */
  from: string | null;
  to: string | null;
}

export interface MomenceReportInput {
  from: string;
  to: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const QUERY_KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,40}$/;

function endpointList(): string {
  return MOMENCE_ENDPOINTS.map((e) => `${e.method} ${e.path}`).join(', ');
}

/** Match a concrete path ("/host/sessions/123/bookings") against the catalog. */
export function matchEndpoint(method: 'GET' | 'POST', path: string): MomenceEndpoint | null {
  const parts = path.split('/');
  return (
    MOMENCE_ENDPOINTS.find((endpoint) => {
      if (endpoint.method !== method) return false;
      const pattern = endpoint.path.split('/');
      if (pattern.length !== parts.length) return false;
      return pattern.every((segment, i) =>
        segment === '{id}' ? /^\d{1,12}$/.test(parts[i]) : segment === parts[i]
      );
    }) ?? null
  );
}

function queryValue(value: unknown): string | null {
  if (typeof value === 'string') return value.length <= 200 ? value : null;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return String(value);
  if (Array.isArray(value) && value.length <= 20) {
    const items = value.map(queryValue);
    return items.every((item): item is string => item !== null) ? items.join(',') : null;
  }
  return null;
}

/** Validate what the model sent. Pure, so the test pins it. */
export function parseMomenceInput(input: Record<string, unknown>): MomenceQuery | ReadError {
  const method = input.method === 'POST' ? 'POST' : 'GET';
  if (input.method !== undefined && input.method !== 'GET' && input.method !== 'POST') {
    return { error: 'method is GET (or POST for /host/members/list only).' };
  }
  if (typeof input.path !== 'string' || !input.path.trim()) {
    return { error: `Give a path. Allowed: ${endpointList()}.` };
  }

  // Accept the path as the docs write it (/api/v2/host/...) or with its query inline.
  let raw = input.path.trim();
  const query: Record<string, string> = {};
  const qs = raw.indexOf('?');
  if (qs >= 0) {
    for (const [key, value] of new URLSearchParams(raw.slice(qs + 1))) query[key] = value;
    raw = raw.slice(0, qs);
  }
  raw = raw.replace(/^https?:\/\/api\.momence\.com/i, '').replace(/^\/?api\/v2/i, '');
  if (!raw.startsWith('/')) raw = `/${raw}`;
  raw = raw.replace(/\/+$/, '');
  if (!/^[A-Za-z0-9/_-]+$/.test(raw)) {
    return { error: 'The path may hold only letters, numbers, dashes and slashes.' };
  }
  const endpoint = matchEndpoint(method, raw);
  if (!endpoint) {
    return {
      error: `${method} ${raw} is not one of the endpoints Pyre Agent may call. Allowed: ${endpointList()}. Report runs go through \`report\`, not a path.`,
    };
  }

  if (input.query !== undefined) {
    if (!input.query || typeof input.query !== 'object' || Array.isArray(input.query)) {
      return { error: 'query is an object of parameter names to values.' };
    }
    for (const [key, value] of Object.entries(input.query as Record<string, unknown>)) {
      if (!QUERY_KEY_RE.test(key)) return { error: `Query parameter ${key} is not a valid name.` };
      const text = queryValue(value);
      if (text === null)
        return { error: `Query parameter ${key} needs a short text, number or true/false.` };
      query[key] = text;
    }
  }

  let body: Record<string, unknown> | null = null;
  if (endpoint.method === 'POST') {
    if (
      input.body !== undefined &&
      (!input.body || typeof input.body !== 'object' || Array.isArray(input.body))
    ) {
      return { error: 'body is an object (the member search filters).' };
    }
    body = { ...((input.body as Record<string, unknown> | undefined) ?? {}) };
    if (JSON.stringify(body).length > 4_000) return { error: 'The search body is too long.' };
  } else if (input.body !== undefined) {
    return { error: 'Only POST /host/members/list takes a body; GET endpoints take query.' };
  }

  if (endpoint.list) {
    // Momence requires both on list endpoints; on the member search they ride in the body.
    const target: Record<string, unknown> = body ?? query;
    const size = Number(target.pageSize ?? DEFAULT_PAGE_SIZE);
    const page = Number(target.page ?? 0);
    if (!Number.isInteger(size) || size < 1) return { error: 'pageSize is a whole number from 1.' };
    if (!Number.isInteger(page) || page < 0) return { error: 'page is a whole number from 0.' };
    target.pageSize = body ? Math.min(size, MAX_PAGE_SIZE) : String(Math.min(size, MAX_PAGE_SIZE));
    target.page = body ? page : String(page);
  }

  let pages = 1;
  if (input.pages !== undefined) {
    if (!endpoint.list) return { error: 'pages applies to list endpoints only.' };
    pages = Number(input.pages);
    if (!Number.isInteger(pages) || pages < 1 || pages > MAX_PAGES) {
      return { error: `pages is 1 to ${MAX_PAGES}.` };
    }
  }

  const fields = parseFields(input.fields);
  if (fields && 'error' in fields) return fields;

  const from = input.from === undefined ? null : String(input.from);
  const to = input.to === undefined ? null : String(input.to);
  if (from !== null || to !== null) {
    if (endpoint.path !== '/host/sales') {
      return {
        error:
          'from/to apply to /host/sales only; sessions and appointments filter with startAfter/startBefore in query.',
      };
    }
    if ((from !== null && !DATE_RE.test(from)) || (to !== null && !DATE_RE.test(to))) {
      return { error: 'from and to are YYYY-MM-DD.' };
    }
    if (from !== null && to !== null && from > to) return { error: 'from is after to.' };
  }

  return { endpoint, path: raw, query, body, pages, fields, from, to };
}

export function parseReportInput(value: unknown): MomenceReportInput | ReadError {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { error: 'report is { from, to } (YYYY-MM-DD) for a total-sales report run.' };
  }
  const { from, to, type } = value as Record<string, unknown>;
  if (type !== undefined && type !== 'total-sales') {
    return { error: 'The only report run Momence offers this account is total-sales.' };
  }
  if (
    typeof from !== 'string' ||
    !DATE_RE.test(from) ||
    typeof to !== 'string' ||
    !DATE_RE.test(to)
  ) {
    return { error: 'report needs from and to as YYYY-MM-DD.' };
  }
  if (from > to) return { error: 'report.from is after report.to.' };
  return { from, to };
}

// --- Output ---

function saleDay(item: unknown): string | null {
  if (!item || typeof item !== 'object') return null;
  const record = item as Record<string, unknown>;
  const when = record.saleDate ?? record.createdAt ?? record.date;
  return typeof when === 'string' ? easternDay(when) : null;
}

// --- Calls ---

interface Paged {
  payload?: unknown[];
  pagination?: { page?: number; pageSize?: number; totalCount?: number; total?: number };
}

function momenceError(error: unknown, what: string): ReadError {
  if (error instanceof MomenceApiError) {
    const hint =
      error.status === 400
        ? ' Momence rejected the parameters: check names and formats against the reference (list endpoints take page from 0 and pageSize up to 100; dates are ISO date-times in UTC).'
        : error.status === 404
          ? ' Nothing at that id, or the endpoint is not on this account.'
          : error.status === 429
            ? ' Momence is rate limiting; wait before asking again.'
            : '';
    return { error: `Momence answered ${error.status} for ${what}.${hint}`, status: 502 };
  }
  throw error;
}

async function callMomence(q: MomenceQuery): Promise<Record<string, unknown> | ReadError> {
  const what = `${q.endpoint.method} ${q.path}`;
  const request = (page: number) => {
    if (q.endpoint.method === 'POST') {
      return momenceRequest<unknown>('POST', q.path, {
        body: q.endpoint.list ? { ...q.body, page } : q.body,
      });
    }
    return momenceRequest<unknown>('GET', q.path, {
      query: q.endpoint.list ? { ...q.query, page: String(page) } : q.query,
    });
  };

  try {
    if (!q.endpoint.list) {
      return { endpoint: what, data: project(withhold(await request(0)), q.fields) };
    }

    const firstPage = Number(q.body?.page ?? q.query.page ?? 0);
    const pageSize = Number(q.body?.pageSize ?? q.query.pageSize);
    const salesWindow = q.endpoint.path === '/host/sales' && (q.from || q.to);
    // A sales window walks newest-first until it passes `from` (Momence has no date filter there).
    const maxPages = salesWindow && q.pages === 1 ? MAX_PAGES : q.pages;
    const items: unknown[] = [];
    let totalCount: number | null = null;
    let pagesRead = 0;
    let more = false;
    let reachedStart = false;

    for (let page = firstPage; page < firstPage + maxPages; page += 1) {
      const data = (await request(page)) as Paged | unknown[];
      pagesRead += 1;
      const batch = Array.isArray(data) ? data : (data?.payload ?? []);
      if (!Array.isArray(data)) {
        totalCount = data?.pagination?.totalCount ?? data?.pagination?.total ?? totalCount;
      }
      if (salesWindow) {
        for (const item of batch) {
          const day = saleDay(item);
          if (day && q.from && day < q.from) reachedStart = true;
          if (day && (!q.from || day >= q.from) && (!q.to || day <= q.to)) items.push(item);
        }
      } else {
        items.push(...batch);
      }
      more =
        batch.length >= pageSize && (totalCount === null || (page + 1) * pageSize < totalCount);
      if (!more || reachedStart) break;
    }

    const result: Record<string, unknown> = {
      endpoint: what,
      page: firstPage,
      pagesRead,
      pageSize,
      totalCount,
      items: project(withhold(items), q.fields),
    };
    if (salesWindow) {
      result.window = { from: q.from, to: q.to, timeZone: 'America/New_York' };
      if (!reachedStart && more) {
        result.note = `Walked ${pagesRead} pages of sales without reaching ${q.from ?? 'the start'}; ask again with page ${firstPage + pagesRead} to keep going.`;
      }
    } else if (more) {
      result.nextPage = firstPage + pagesRead;
    }
    return fitResult(result);
  } catch (error) {
    return momenceError(error, what);
  }
}

/** Count one agent report run against today's budget; false when it is spent. */
async function takeReportRun(): Promise<boolean> {
  const redis = getRedis();
  if (!redis) return true;
  const key = `pyre-agent:momence-report-runs:${easternDay(new Date().toISOString())}`;
  const used = await redis.incr(key);
  if (used === 1) await redis.expire(key, 2 * 24 * 60 * 60);
  return used <= REPORT_RUNS_PER_DAY;
}

async function runReport(input: MomenceReportInput): Promise<Record<string, unknown> | ReadError> {
  if (!(await takeReportRun())) {
    return {
      error: `Pyre Agent has started its ${REPORT_RUNS_PER_DAY} Momence report runs for today. Use /host/sales with from/to instead, or fetch an earlier run with GET /host/reports/{id}.`,
      status: 429,
    };
  }
  try {
    const runId = await createReportRun({
      reportType: 'TOTAL_SALES',
      from: input.from,
      to: input.to,
    });
    for (let poll = 0; poll < REPORT_POLLS; poll += 1) {
      await new Promise((resolve) => setTimeout(resolve, REPORT_POLL_MS));
      const run = await getReportRun(runId);
      if (run.status === 'completed') {
        return fitResult({
          report: 'total-sales',
          runId,
          from: input.from,
          to: input.to,
          status: 'completed',
          items: withhold(run.data?.items ?? []),
        });
      }
    }
    return {
      report: 'total-sales',
      runId,
      status: 'running',
      note: `Still running. Fetch it with path /host/reports/${runId} in a moment.`,
    };
  } catch (error) {
    if (error instanceof ReportUnavailableError) {
      return {
        error: `Momence refused the total-sales report run (${error.status}).`,
        status: 502,
      };
    }
    return momenceError(error, 'POST /host/reports');
  }
}

export const momenceRead: AgentRead = {
  canRead: (access) => access.isAdmin,
  noAccess:
    "Querying the Momence API directly is for admins only: it returns every guest's bookings, purchases and visits. Use the Guests and Business reads instead, or ask an admin.",
  async read(_db, _reader, input) {
    if (input.report !== undefined) {
      if (input.path !== undefined) return { error: 'Give either path or report, not both.' };
      const report = parseReportInput(input.report);
      if ('error' in report) return report;
      return runReport(report);
    }
    const query = parseMomenceInput(input);
    if ('error' in query) return query;
    return callMomence(query);
  },
};
