// The review UI's calls to /api/admin/suggestions, shared by the panel on a
// source record (useSuggestions) and the inbox. Client-bundle-safe.

import type { Assignable } from '@/lib/boards/people';
import type { BoardFieldRow } from '@/lib/db';
import type { DueDays } from '@/lib/suggestions/priority';
import {
  type InventoryOption,
  MAX_DECISION_BATCH,
  type SuggestionResultLink,
  type SuggestionSourceType,
  type SuggestionView,
} from '@/lib/suggestions/types';

const ENDPOINT = '/api/admin/suggestions';

/** A failed call, with what the server said (and, for a conflict, what changed). */
export class SuggestionError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly detail?: Record<string, unknown>,
    readonly suggestion?: SuggestionView
  ) {
    super(message);
  }
}

async function send<T>(method: 'POST' | 'PATCH', body: Record<string, unknown>): Promise<T> {
  const res = await fetch(ENDPOINT, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as T & {
    error?: string;
    detail?: Record<string, unknown>;
    suggestion?: SuggestionView;
  };
  if (!res.ok) {
    throw new SuggestionError(
      data.error ?? `HTTP ${res.status}`,
      res.status,
      data.detail,
      data.suggestion
    );
  }
  return data;
}

export interface Decided {
  suggestion: SuggestionView;
  result?: SuggestionResultLink;
}

export function approve(id: string, payload: unknown, note?: string): Promise<Decided> {
  return send('POST', { action: 'approve', id, payload, ...(note ? { note } : {}) });
}

/** One suggestion's outcome in a batch approval. */
export type BatchDecision =
  | { id: string; ok: true; suggestion: SuggestionView; result?: SuggestionResultLink }
  | { id: string; ok: false; status: number; error: string; suggestion?: SuggestionView };

/**
 * Approve several at once (an inventory update); each succeeds or fails on
 * its own. A reason is recorded on every one of them. A long update goes in
 * parts, in the order given, so the caller puts increases before decreases
 * (inventory-order). If a later part fails as a whole, it and the rest come
 * back as failed, and what the earlier parts settled still counts.
 */
export async function approveMany(
  items: { id: string; payload: unknown }[],
  note?: string
): Promise<BatchDecision[]> {
  const settled: BatchDecision[] = [];
  for (let i = 0; i < items.length; i += MAX_DECISION_BATCH) {
    try {
      const { decisions } = await send<{ decisions: BatchDecision[] }>('POST', {
        action: 'approve_many',
        items: items.slice(i, i + MAX_DECISION_BATCH),
        ...(note ? { note } : {}),
      });
      settled.push(...decisions);
    } catch (e) {
      if (i === 0) throw e;
      const error = e instanceof Error ? e.message : 'Something went wrong';
      const status = e instanceof SuggestionError ? e.status : 0;
      settled.push(...items.slice(i).map(({ id }) => ({ id, ok: false as const, status, error })));
      break;
    }
  }
  return settled;
}

export function dismiss(id: string, note?: string): Promise<Decided> {
  return send('POST', { action: 'dismiss', id, ...(note ? { note } : {}) });
}

export function saveEdit(id: string, payload: unknown): Promise<Decided> {
  return send('PATCH', { id, payload });
}

export function rebase(id: string): Promise<Decided> {
  return send('POST', { action: 'rebase', id });
}

export function requestSuggestions(
  sourceType: SuggestionSourceType,
  sourceId: string
): Promise<{ run: import('@/lib/suggestions/types').RunView }> {
  return send('POST', { action: 'suggest', sourceType, sourceId });
}

/** A board as the card editor needs it: where a card can go and what it can hold. */
export interface BoardOption {
  id: string;
  slug: string;
  name: string;
  card_noun: string;
  /** Open columns, then done ones (for work already finished). */
  columns: { key: string; label: string; kind: 'open' | 'done' }[];
  fields: BoardFieldRow[];
  /** Who a new card here is put on when nobody is named. */
  default_assignee_emails: string[];
}

/** What the card editor picks from: the boards, who can be assigned, and the due-days grid. */
export interface CardContext {
  boards: BoardOption[];
  owners: Assignable[];
  dueDays: DueDays;
}

let boardsPromise: Promise<CardContext> | null = null;

/** The active boards and their pickers, fetched once per page. */
export function loadBoardOptions(): Promise<CardContext> {
  boardsPromise ??= fetch(`${ENDPOINT}?context=boards`)
    .then(async (res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as CardContext;
    })
    .catch((error) => {
      boardsPromise = null;
      throw error;
    });
  return boardsPromise;
}

export interface CurrentSop {
  id: string;
  slug: string;
  title: string;
  content_md: string;
  current_version: number;
}

export async function loadCurrentSop(id: string): Promise<CurrentSop> {
  const res = await fetch(`${ENDPOINT}?context=sop&id=${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return ((await res.json()) as { sop: CurrentSop }).sop;
}

let inventoryPromise: Promise<InventoryOption[]> | null = null;

/** The active inventory items, fetched once per page, for the count editor's item picker. */
export function loadInventoryOptions(): Promise<InventoryOption[]> {
  inventoryPromise ??= fetch(`${ENDPOINT}?context=inventory`)
    .then(async (res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return ((await res.json()) as { items: InventoryOption[] }).items;
    })
    .catch((error) => {
      inventoryPromise = null;
      throw error;
    });
  return inventoryPromise;
}

/** Drop the cached items (after a batch adds some), so the next picker reads them afresh. */
export function forgetInventoryOptions(): void {
  inventoryPromise = null;
}
