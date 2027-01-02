// What a Pyre Agent artifact is, as the server stores it and the chat and the
// library show it: a page the agent built out of HTML, CSS and JavaScript (a
// dashboard, a document), drawn in a sandboxed frame. Pure and
// client-bundle-safe; storage and access are in ./artifacts, the frame in
// ./artifact-frame, and the live data a page can ask for in ./artifact-data.

import type { TrailStep } from '@/lib/knowledge/trail';

export const ARTIFACTS_HREF = '/admin/ask/artifacts';

export const ARTIFACT_KINDS = ['dashboard', 'document', 'page'] as const;
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

export const ARTIFACT_KIND_LABELS: Record<ArtifactKind, string> = {
  dashboard: 'Dashboard',
  document: 'Document',
  page: 'Page',
};

/** The longest page the agent may write, in characters. */
export const ARTIFACT_MAX_HTML = 300_000;
export const ARTIFACT_MAX_TITLE = 120;
/** The most people one artifact can be shared with by name. */
export const ARTIFACT_MAX_SHARED_WITH = 30;
/** An artifact nobody kept goes with its conversation after this many days. */
export const ARTIFACT_UNSAVED_DAYS = 30;

/** What the caller may do with an artifact. Only its owner changes or shares it. */
export type ArtifactRole = 'owner' | 'viewer';

/** An artifact as a list or a card shows it: everything but the page itself. */
export interface ArtifactSummary {
  id: string;
  title: string;
  kind: ArtifactKind;
  version: number;
  /** Kept in the library; false while it lives only in its conversation. */
  saved: boolean;
  /** Put away by its owner: out of the lists, but kept, and restorable. */
  archived: boolean;
  /** When it goes with its conversation; null once it is kept or archived. */
  expiresAt: string | null;
  role: ArtifactRole;
  /** Whose it is, as a name. */
  ownerName: string;
  /** Shared with everyone who holds Pyre Agent. */
  sharedWithStaff: boolean;
  /** The people it is shared with by name (emails); only its owner is told. */
  sharedWith: string[];
  /** The conversation it was made in, for its owner. */
  sessionId: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Where a person filed an artifact in their own library; 0 is never placed. */
export interface ArtifactPlace {
  sectionId: string | null;
  sortOrder: number;
}

/** The same with the page, for drawing it. */
export interface ArtifactView extends ArtifactSummary {
  html: string;
}

/** When an artifact nobody kept is let go: so many days after its last change. */
export function artifactExpiry(updatedAt: string): string {
  return new Date(Date.parse(updatedAt) + ARTIFACT_UNSAVED_DAYS * 86_400_000).toISOString();
}

/** "Expires in 12 days", for an artifact that has not been kept. */
export function expiryLabel(expiresAt: string, now = Date.now()): string {
  const days = Math.ceil((Date.parse(expiresAt) - now) / 86_400_000);
  if (days <= 0) return 'Expires today';
  if (days === 1) return 'Expires within a day';
  return `Expires in ${days} days`;
}

const MARKDOWN_BLOCK_RE =
  /(<script\b[^>]*\btype\s*=\s*(["'])text\/markdown\2[^>]*>)([\s\S]*?)(<\/script>)/gi;
const FENCE_RE = /^\s*(```|~~~)/;
const TASK_LINE_RE = /^(\s*(?:[-*+]|\d+[.)])\s+\[)( |x|X)(\]\s)/;
const RULE_RE = /^\s*([-*_])(\s*\1){2,}\s*$/;

/**
 * A page with one task of one markdown block ticked or cleared: the `index`th
 * task line (from 0, outside code fences) of the `block`th
 * <script type="text/markdown"> (from 0). Null when there is no such task.
 * Counts as the frame's renderer does (./artifact-markdown).
 */
export function toggleArtifactTask(
  html: string,
  block: number,
  index: number,
  checked: boolean
): string | null {
  let at = -1;
  let done = false;
  const next = html.replace(
    MARKDOWN_BLOCK_RE,
    (whole: string, open: string, _quote: string, body: string, close: string) => {
      at += 1;
      if (at !== block) return whole;
      let seen = -1;
      let fenced = false;
      const lines = body.split('\n').map((line) => {
        if (FENCE_RE.test(line)) {
          fenced = !fenced;
          return line;
        }
        if (fenced || RULE_RE.test(line) || !TASK_LINE_RE.test(line)) return line;
        seen += 1;
        if (seen !== index) return line;
        done = true;
        return line.replace(
          TASK_LINE_RE,
          (_match: string, before: string, _mark: string, after: string) =>
            `${before}${checked ? 'x' : ' '}${after}`
        );
      });
      return `${open}${lines.join('\n')}${close}`;
    }
  );
  return done ? next : null;
}

export function artifactHref(id: string): string {
  return `${ARTIFACTS_HREF}/${id}`;
}

/** Its printable copy: black on white, with the browser's print dialog (and Save as PDF). */
export function artifactPrintHref(id: string): string {
  return `${artifactHref(id)}/print`;
}

/** What a Print button opens: the printable copy, with the print dialog opening on it by itself. */
export function artifactPrintNowHref(id: string): string {
  return `${artifactPrintHref(id)}?dialog=1`;
}

/** The Realtime topic an artifact's changes are broadcast on (the migration's trigger). */
export function artifactTopic(id: string): string {
  return `pyre-artifact:${id}`;
}

export function isArtifactKind(value: unknown): value is ArtifactKind {
  return typeof value === 'string' && (ARTIFACT_KINDS as readonly string[]).includes(value);
}

/** The agent tools whose result names an artifact for the chat to draw. */
export const ARTIFACT_TOOLS: ReadonlySet<string> = new Set(['create_artifact', 'update_artifact']);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The artifact id in a create or update result (JSON with { artifact: { id } }). */
export function artifactIdOf(output: string | undefined): string | null {
  if (!output) return null;
  try {
    const parsed = JSON.parse(output) as { artifact?: { id?: unknown } } | null;
    const id = parsed?.artifact?.id;
    return typeof id === 'string' && UUID_RE.test(id) ? id.toLowerCase() : null;
  } catch {
    // A result cut for the trail is no longer JSON; the id sits near its start.
    const match = /"artifact"\s*:\s*\{\s*"id"\s*:\s*"([0-9a-f-]{36})"/i.exec(output);
    return match && UUID_RE.test(match[1]) ? match[1].toLowerCase() : null;
  }
}

/** Every finished step that made or changed an artifact, by its call. */
export function artifactChanges(turns: { trail: TrailStep[] }[]): { callId: string; id: string }[] {
  const changes: { callId: string; id: string }[] = [];
  for (const turn of turns) {
    for (const step of turn.trail) {
      if (step.kind !== 'tool' || !ARTIFACT_TOOLS.has(step.tool) || step.status !== 'completed') {
        continue;
      }
      const id = artifactIdOf(step.output);
      if (id) changes.push({ callId: step.callId, id });
    }
  }
  return changes;
}

/** The artifacts a turn's trail made or changed, each once, in order. */
export function artifactIdsOf(trail: TrailStep[]): string[] {
  const ids: string[] = [];
  for (const step of trail) {
    if (step.kind !== 'tool' || !ARTIFACT_TOOLS.has(step.tool) || step.status !== 'completed') {
      continue;
    }
    const id = artifactIdOf(step.output);
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/**
 * Each artifact's card goes under the latest turn that made or changed it, so
 * a conversation that keeps refining one dashboard shows it once, beside the
 * newest word on it.
 */
export function artifactsByTurn(
  turns: { id: string; trail: TrailStep[] }[]
): Map<string, string[]> {
  const latest = new Map<string, string>();
  for (const turn of turns) {
    for (const id of artifactIdsOf(turn.trail)) latest.set(id, turn.id);
  }
  const byTurn = new Map<string, string[]>();
  for (const [id, turnId] of latest) byTurn.set(turnId, [...(byTurn.get(turnId) ?? []), id]);
  return byTurn;
}
