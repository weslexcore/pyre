// What the agent's direct API reads (./momence, ./stripe) do to a response
// before the model sees it: withhold contact details and secrets, keep only
// the fields asked for, and cut it to a size a conversation can hold.
// Server-only.

import type { ReadError } from './types';

export const MAX_RESULT_CHARS = 60_000;

const FIELD_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*){0,3}$/;

/** The `fields` a call asked to keep, or null for all of them. */
export function parseFields(value: unknown): string[] | null | ReadError {
  if (value === undefined) return null;
  if (!Array.isArray(value) || value.length === 0 || value.length > 40) {
    return {
      error:
        'fields is a list of 1 to 40 field names, dots for nested ones, e.g. ["id", "customer.name"].',
    };
  }
  for (const field of value) {
    if (typeof field !== 'string' || !FIELD_RE.test(field)) {
      return { error: `${String(field)} is not a field name (dots for nested fields).` };
    }
  }
  return value as string[];
}

/** Keys whose values never leave: contact details, addresses, birthdays, secrets. */
const WITHHELD_KEY =
  /e-?mail|phone|mobile|address|street|postcode|postal|zip|birth|password|secret|token|apikey|api_key|iban|card(number|last4|holder)|ssn/i;
const EMAIL_IN_TEXT = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
export const WITHHELD = '[withheld]';

/**
 * A copy of an API response with contact details and secrets removed:
 * withheld keys, the value of a custom field whose label is one (Momence's
 * customerFields are { label, value }), and any email address inside text.
 * `also` names further keys to drop, for what one API has and others do not.
 */
export function withhold(value: unknown, also?: RegExp): unknown {
  if (typeof value === 'string') return value.replace(EMAIL_IN_TEXT, WITHHELD);
  if (Array.isArray(value)) return value.map((item) => withhold(item, also));
  if (!value || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  const labelled = typeof record.label === 'string' && WITHHELD_KEY.test(record.label);
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(record)) {
    if (WITHHELD_KEY.test(key) || also?.test(key)) continue;
    out[key] = labelled && key === 'value' ? WITHHELD : withhold(item, also);
  }
  return out;
}

function pick(item: unknown, fields: string[]): unknown {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    const parts = field.split('.');
    let source: unknown = item;
    for (const part of parts) {
      source =
        source && typeof source === 'object' && !Array.isArray(source)
          ? (source as Record<string, unknown>)[part]
          : undefined;
    }
    if (source === undefined) continue;
    let target = out;
    parts.slice(0, -1).forEach((part) => {
      target[part] = (target[part] as Record<string, unknown> | undefined) ?? {};
      target = target[part] as Record<string, unknown>;
    });
    target[parts[parts.length - 1]] = source;
  }
  return out;
}

/** Keep the listed fields of each item (or of the one resource). */
export function project(value: unknown, fields: string[] | null): unknown {
  if (!fields) return value;
  return Array.isArray(value) ? value.map((item) => pick(item, fields)) : pick(value, fields);
}

/**
 * Cut a result's items until it fits MAX_RESULT_CHARS, newest pages first
 * kept, and say how many were dropped. A single resource too big to send
 * is refused with advice instead.
 */
export function fitResult(
  result: Record<string, unknown>,
  limit = MAX_RESULT_CHARS
): Record<string, unknown> {
  if (JSON.stringify(result).length <= limit) return result;
  const items = result.items;
  if (!Array.isArray(items)) {
    return {
      ...Object.fromEntries(Object.entries(result).filter(([key]) => key !== 'data')),
      data: null,
      note: `The response was over ${limit} characters. Ask again with fields to keep only what the question needs.`,
    };
  }
  let keep = items.length;
  let fitted: Record<string, unknown> = result;
  while (keep > 0) {
    keep = Math.floor(keep * 0.75);
    fitted = {
      ...result,
      items: items.slice(0, keep),
      truncated: { returned: keep, received: items.length },
      note: `Only the first ${keep} of ${items.length} items fit. Ask again with fields, a smaller pageSize, or narrower filters to see the rest.`,
    };
    if (JSON.stringify(fitted).length <= limit) return fitted;
  }
  return fitted;
}

/** The Eastern calendar day of an ISO instant. */
export function easternDay(iso: string): string | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}
