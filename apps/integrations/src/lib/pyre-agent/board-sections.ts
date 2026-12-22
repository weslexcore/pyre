// Sections on the goals and boards index, as Pyre Agent proposes changes to
// them: new sections, renamed ones, and boards moved from one to another (or
// out of every section). Checked against the live sections and boards and
// the asker's access (only people who manage boards reshape the index, as on
// the page), and stored as the calls the page's own routes take
// (/api/admin/board-sections, /api/admin/board-order).
//
// A move names its section by name, so it can land in a section the same
// proposal creates; which boards sit there, in what order, is read again at
// apply time (resolveSectionMove), because board-order takes the whole list
// of a section's boards and the index may have changed since. Server-only.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { PageAccess } from '@/components/admin/adminTools';
import { canManageBoards } from '@/lib/boards/access';
import { boardsInOrder } from '@/lib/boards/sections';
import { loadBoards, loadSections } from '@/lib/boards/store';
import { BOARD_LIMITS } from '@/lib/boards/types';
import type { BoardSectionRow } from '@/lib/db';
import type { ApplyStep } from './types';

export const BOARD_SECTIONS_API = '/api/admin/board-sections';
export const BOARD_ORDER_API = '/api/admin/board-order';
export const SECTION_STEPS: ReadonlySet<string> = new Set([
  `POST ${BOARD_SECTIONS_API}`,
  `PATCH ${BOARD_SECTIONS_API}`,
  `PUT ${BOARD_ORDER_API}`,
]);

const MAX_CHANGES = 40;

type Checked =
  | { ok: true; proposal: { summary: string; details: string[]; steps: ApplyStep[] } }
  | { ok: false; error: string };

function fail(error: string): { ok: false; error: string } {
  return { ok: false, error };
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

function findSection(sections: BoardSectionRow[], name: string): BoardSectionRow | null {
  const wanted = name.toLowerCase();
  return sections.find((s) => s.id === name || s.name.toLowerCase() === wanted) ?? null;
}

/**
 * { createSections?: string[], renameSections?: [{ section, name }],
 *   moves?: [{ board: slug, section: name | null }] }
 */
export async function checkSectionChange(
  db: SupabaseClient,
  access: PageAccess,
  input: Record<string, unknown>
): Promise<Checked> {
  if (!canManageBoards(access)) {
    return fail(
      'Only people who manage the boards can change the sections; suggest it to someone who holds the Boards tool'
    );
  }
  const [sections, boards] = await Promise.all([loadSections(db), loadBoards(db)]);
  const creates = Array.isArray(input.createSections) ? input.createSections.map(text) : [];
  const renames = Array.isArray(input.renameSections) ? input.renameSections : [];
  const moves = Array.isArray(input.moves) ? input.moves : [];
  if (creates.length + renames.length + moves.length === 0) {
    return fail('Nothing to change: give createSections, renameSections, or moves');
  }
  if (creates.length + renames.length + moves.length > MAX_CHANGES) {
    return fail(`At most ${MAX_CHANGES} changes in one proposal`);
  }

  const steps: ApplyStep[] = [];
  const details: string[] = [];
  /** Section names as they will be once this applies, lowercased, for the moves. */
  const names = new Set(sections.map((s) => s.name.toLowerCase()));

  for (const name of creates) {
    if (!name || name.length > BOARD_LIMITS.sectionName) {
      return fail(`A section name must be 1–${BOARD_LIMITS.sectionName} characters`);
    }
    if (names.has(name.toLowerCase())) return fail(`There is already a section called "${name}"`);
    names.add(name.toLowerCase());
    steps.push({ method: 'POST', path: BOARD_SECTIONS_API, body: { name } });
    details.push(`New section: ${name}`);
  }
  if (sections.length + creates.length > BOARD_LIMITS.sectionsPerIndex) {
    return fail('That would be more sections than the index holds');
  }

  for (const raw of renames) {
    const rename = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const section = findSection(sections, text(rename.section));
    if (!section) {
      return fail(
        `No section "${text(rename.section)}"; the sections are ${sections.map((s) => s.name).join(', ') || 'none yet'}`
      );
    }
    const name = text(rename.name);
    if (!name || name.length > BOARD_LIMITS.sectionName) {
      return fail(`A section name must be 1–${BOARD_LIMITS.sectionName} characters`);
    }
    if (name.toLowerCase() !== section.name.toLowerCase() && names.has(name.toLowerCase())) {
      return fail(`There is already a section called "${name}"`);
    }
    names.delete(section.name.toLowerCase());
    names.add(name.toLowerCase());
    steps.push({ method: 'PATCH', path: BOARD_SECTIONS_API, body: { id: section.id, name } });
    details.push(`Rename "${section.name}" to "${name}"`);
  }

  const moved = new Set<string>();
  for (const raw of moves) {
    const move = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const slug = text(move.board);
    const board = boards.find((b) => b.slug === slug);
    if (!board) return fail(`No board "${slug}"; use a board slug from get_goals_and_boards`);
    if (moved.has(board.id)) return fail(`"${board.name}" is moved twice`);
    moved.add(board.id);
    const target = move.section === null ? '' : text(move.section);
    if (target && !names.has(target.toLowerCase())) {
      return fail(
        `No section "${target}": create it in the same proposal (createSections), or use one of ${sections.map((s) => s.name).join(', ') || 'none yet'}`
      );
    }
    const from = sections.find((s) => s.id === board.section_id)?.name ?? null;
    if ((from ?? '').toLowerCase() === target.toLowerCase()) continue;
    steps.push({
      method: 'PUT',
      path: BOARD_ORDER_API,
      body: {},
      resolveSectionMove: { board: board.slug, section: target || null },
    });
    details.push(
      `Move ${board.name} ${from ? `from ${from} ` : ''}${target ? `to ${target}` : 'out of its section'}`
    );
  }
  if (steps.length === 0) return fail('That would not change anything');

  const summary =
    details.length === 1 ? details[0] : `Rearrange the boards: ${details.length} changes`;
  return { ok: true, proposal: { summary: summary.slice(0, 300), details, steps } };
}

/**
 * A move's board-order call, as it stands now: every board already in the
 * target section in its order, then the moved board, filed there. Null when
 * the board or the section is gone.
 */
export async function sectionMoveBody(
  db: SupabaseClient,
  move: { board: string; section: string | null }
): Promise<Record<string, unknown> | null> {
  const [sections, boards] = await Promise.all([loadSections(db), loadBoards(db)]);
  const board = boards.find((b) => b.slug === move.board);
  if (!board) return null;
  const section = move.section ? findSection(sections, move.section) : null;
  if (move.section && !section) return null;
  const sectionId = section?.id ?? null;
  const staying = boardsInOrder(
    boards.filter((b) => b.section_id === sectionId && b.id !== board.id),
    sections
  );
  return { sectionId, boardIds: [...staying.map((b) => b.id), board.id] };
}

/** Run every call in order; a failed one is counted, not fatal. */
export async function replaySectionChange(
  db: SupabaseClient,
  steps: ApplyStep[],
  run: (step: ApplyStep) => Promise<{ status: number; body: Record<string, unknown> }>
): Promise<{ ok: true; failed: string[] } | { ok: false; error: string }> {
  const failed: string[] = [];
  let firstError = '';
  for (const step of steps) {
    let body = step.body;
    if (step.resolveSectionMove) {
      const resolved = await sectionMoveBody(db, step.resolveSectionMove);
      if (!resolved) {
        failed.push(`moving ${step.resolveSectionMove.board}`);
        firstError ||= 'the board or the section is gone';
        continue;
      }
      body = resolved;
    }
    const response = await run({ ...step, body });
    if (response.status >= 300) {
      const what = step.resolveSectionMove
        ? `moving ${step.resolveSectionMove.board}`
        : String(step.body.name ?? 'a section');
      failed.push(what);
      firstError ||=
        typeof response.body.error === 'string' ? response.body.error : `HTTP ${response.status}`;
    }
  }
  if (failed.length === steps.length) return fail(firstError || 'None of it could be applied');
  return { ok: true, failed };
}
