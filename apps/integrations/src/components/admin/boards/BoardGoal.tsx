// The goal a board serves, at the top of the board: what we are trying to
// achieve, the KPIs that say whether we got there, and the task bar for the
// cards below. Everything the old goal page did, on the board it was for.
//
// Two progress reads that never merge — the KPI meters are outcome, the task
// bar is output — because the case that matters is exactly the one where
// they disagree.
//
// Completion is a button, never a consequence. Pressing it opens a dialog
// showing both numbers and asking what was true; the answer is stored on the
// goal and in its trail.
//
// Who may do what follows the board's grants: anyone who can open the board
// sees the goal and may type in a KPI measurement (canWorkGoal); writing the
// goal, defining KPIs, detaching it, deleting it, and calling it met need the
// whole tool (canManage).

import { useMemo, useState } from 'react';
import { CircleCheckIcon, EditIcon, TrashIcon, UnlinkIcon } from '@/components/admin/ChatIcons';
import { formButtonClass, iconButtonClass } from '@/components/admin/ui';
import type { Assignable } from '@/lib/boards/people';
import { sendJson } from '@/lib/client/api';
import type { BoardCardRow, BoardColumnRow, BoardRow, GoalKpiRow, GoalRow } from '@/lib/db';
import { completionPreview } from '@/lib/goals/access';
import { formatDaysLeft, goalRollup } from '@/lib/goals/progress';
import { type PeopleNames, personName } from '@/lib/sops/names';
import { ConfirmDialog } from '../ConfirmDialog';
import { CompleteGoalDialog } from '../goals/CompleteGoalDialog';
import { GoalForm } from '../goals/GoalForm';
import { GoalKpis } from '../goals/GoalKpis';
import {
  formatYmd,
  GoalStatusBadge,
  PaceChip,
  primaryButtonClass,
  QuietChip,
  raisedCardClass,
  SectionTitle,
  selectClass,
  TaskBar,
} from '../goalsUi';
import { SopMarkdown } from '../SopMarkdown';
import { StaffAvatar } from '../StaffAvatar';

export function BoardGoal({
  board,
  goal,
  kpis,
  cards,
  columns,
  people,
  owners,
  today,
  canManage,
  canWorkGoal,
  busy,
  mutate,
  onCompleted,
}: {
  board: BoardRow;
  goal: GoalRow | null;
  kpis: GoalKpiRow[];
  cards: BoardCardRow[];
  columns: BoardColumnRow[];
  people: PeopleNames;
  owners: Assignable[];
  today: string;
  canManage: boolean;
  canWorkGoal: boolean;
  busy: boolean;
  /** Runs a write and reloads the board; rejects with the API's message. */
  mutate: (run: () => Promise<unknown>) => Promise<void>;
  /** Fired once a completion has actually landed. */
  onCompleted: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [completing, setCompleting] = useState(false);
  const [detaching, setDetaching] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const columnsById = useMemo(
    () => new Map(columns.map((column) => [column.id, column])),
    [columns]
  );
  const rollup = useMemo(
    () => (goal ? goalRollup(goal, [], cards, kpis, columnsById, today) : null),
    [goal, cards, kpis, columnsById, today]
  );

  const nowIso = new Date().toISOString();

  // No goal yet: the board just shows its cards. Setting one is a
  // manager's change to the board's shape, so it lives in Board settings
  // (SetBoardGoal).
  if (!goal || !rollup) return null;

  const preview = completionPreview(kpis, cards, columnsById);

  return (
    <div className="space-y-4">
      {editing ? (
        <GoalForm
          goal={goal}
          owners={owners}
          busy={busy}
          onCancel={() => setEditing(false)}
          onSave={async (values) => {
            await mutate(() => sendJson('/api/admin/goals', 'PATCH', { id: goal.id, ...values }));
            setEditing(false);
          }}
        />
      ) : (
        <section className={raisedCardClass}>
          <SectionTitle
            note={
              rollup.kpis.total > 0
                ? `${rollup.kpis.met} of ${rollup.kpis.total} KPIs met`
                : undefined
            }
          >
            Goal
          </SectionTitle>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <h2 className="min-w-0 break-words font-primary-semibold text-xl text-[var(--pyre-creme)]">
              {goal.title}
            </h2>
            {canManage && (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className={`${iconButtonClass}`}
                  aria-label="Edit"
                  title="Edit"
                  onClick={() => setEditing(true)}
                >
                  <EditIcon />
                </button>
                <button
                  type="button"
                  className={`${iconButtonClass}`}
                  aria-label="Detach"
                  title="Detach this goal from the board"
                  onClick={() => setDetaching(true)}
                >
                  <UnlinkIcon />
                </button>
                <button
                  type="button"
                  className={`${iconButtonClass} hover:!border-[var(--pyre-red)]/60 hover:!text-[var(--pyre-red)]`}
                  aria-label="Delete"
                  title="Delete"
                  onClick={() => setDeleting(true)}
                >
                  <TrashIcon />
                </button>
                {goal.status !== 'completed' && (
                  <button
                    type="button"
                    className={`${iconButtonClass} !border-[var(--pyre-gold)]/40 !bg-[var(--pyre-gold)]/10 !text-[var(--pyre-gold)] hover:!border-[var(--pyre-gold)]`}
                    aria-label="Mark completed"
                    title="Mark completed"
                    disabled={busy}
                    onClick={() => setCompleting(true)}
                  >
                    <CircleCheckIcon />
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="mt-2 flex flex-wrap items-center gap-2">
            <GoalStatusBadge status={goal.status} />
            <PaceChip pace={rollup.pace} />
            {goal.owner_email && (
              <QuietChip>
                <span className="inline-flex items-center gap-1.5">
                  <StaffAvatar
                    email={goal.owner_email}
                    name={personName(goal.owner_email, people)}
                    size="xs"
                  />
                  {personName(goal.owner_email, people)}
                </span>
              </QuietChip>
            )}
            {goal.area && <QuietChip>{goal.area}</QuietChip>}
            {goal.target_date && (
              <QuietChip>
                {formatYmd(goal.target_date)} · {formatDaysLeft(rollup.daysLeft)}
              </QuietChip>
            )}
          </div>

          <div className="mt-3 grid grid-cols-1 gap-4">
            <div>
              <p className="mb-1 font-mono text-[10px] uppercase tracking-wide text-white/35">
                {board.card_noun}s done
              </p>
              <TaskBar progress={rollup.tasks} />
            </div>

            <GoalKpis
              goalId={goal.id}
              kpis={kpis}
              nowIso={nowIso}
              busy={busy}
              canManage={canManage}
              canMeasure={canWorkGoal}
              mutate={mutate}
            />
          </div>

          {goal.description_md.trim() && (
            <div className="mt-4 border-t border-white/10 pt-3">
              <SopMarkdown content={goal.description_md} />
            </div>
          )}

          {goal.status === 'completed' && (
            <p className="mt-4 border-t border-white/10 pt-3 text-sm text-white/60">
              Completed{goal.completed_by ? ` by ${personName(goal.completed_by, people)}` : ''}
              {goal.completed_at ? ` on ${formatYmd(goal.completed_at.slice(0, 10))}` : ''}.
              {goal.completion_note && (
                <span className="mt-1 block whitespace-pre-wrap text-white/50">
                  {goal.completion_note}
                </span>
              )}
            </p>
          )}
        </section>
      )}

      {completing && (
        <CompleteGoalDialog
          goalTitle={goal.title}
          preview={preview}
          busy={busy}
          onCancel={() => setCompleting(false)}
          onConfirm={(note) => {
            setCompleting(false);
            void mutate(async () => {
              const saved = await sendJson('/api/admin/goals', 'PATCH', {
                id: goal.id,
                status: 'completed',
                completionNote: note || null,
              });
              // Only once it has actually landed — a goal that failed to save
              // does not get a celebration.
              onCompleted();
              return saved;
            });
          }}
        />
      )}

      {detaching && (
        <ConfirmDialog
          title="Detach this goal from the board?"
          body={`"${goal.title}" keeps its KPIs and its history and can be picked up by another board. The ${board.card_noun}s here stop counting toward it.`}
          confirmLabel="Detach"
          busy={busy}
          onCancel={() => setDetaching(false)}
          onConfirm={() => {
            setDetaching(false);
            void mutate(() =>
              sendJson('/api/admin/boards', 'PATCH', { slug: board.slug, goalId: null })
            );
          }}
        />
      )}

      {deleting && (
        <ConfirmDialog
          title={`Delete “${goal.title}”?`}
          body={`The goal, its KPIs and every measurement, and its history are gone for good. The board and its ${board.card_noun}s stay. To keep the record instead, detach it or mark it dropped.`}
          confirmLabel="Delete goal"
          danger
          busy={busy}
          onCancel={() => setDeleting(false)}
          onConfirm={() => {
            const id = goal.id;
            setDeleting(false);
            void mutate(() => sendJson(`/api/admin/goals?id=${id}`, 'DELETE'));
          }}
        />
      )}
    </div>
  );
}

/**
 * A board with no goal: write one for it, or take one already written that
 * no board serves yet. Shown in Board settings, to managers only.
 */
export function SetBoardGoal({
  board,
  owners,
  unattachedGoals = [],
  busy,
  mutate,
}: {
  board: Pick<BoardRow, 'slug'>;
  owners: Assignable[];
  /** Open goals no board serves yet. */
  unattachedGoals?: GoalRow[];
  busy: boolean;
  /** Runs a write and reloads the board; rejects with the API's message. */
  mutate: (run: () => Promise<unknown>) => Promise<void>;
}) {
  const [settingGoal, setSettingGoal] = useState(false);
  const [existingId, setExistingId] = useState('');

  return (
    <>
      {settingGoal ? (
        <GoalForm
          owners={owners}
          busy={busy}
          heading="What is this board for?"
          onCancel={() => setSettingGoal(false)}
          onSave={async (values) => {
            await mutate(() =>
              sendJson('/api/admin/goals', 'POST', { ...values, boardSlug: board.slug })
            );
            setSettingGoal(false);
          }}
        />
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={primaryButtonClass}
              disabled={busy}
              onClick={() => setSettingGoal(true)}
            >
              Set a goal
            </button>
            {unattachedGoals.length > 0 && (
              <>
                <span className="font-mono text-xs text-white/35">or use one already written</span>
                <label className="sr-only" htmlFor="board-existing-goal">
                  Existing goal
                </label>
                <select
                  id="board-existing-goal"
                  className={`${selectClass} w-auto`}
                  value={existingId}
                  onChange={(e) => setExistingId(e.target.value)}
                >
                  <option value="">Pick a goal…</option>
                  {unattachedGoals.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.title}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className={formButtonClass}
                  disabled={busy || !existingId}
                  onClick={() =>
                    void mutate(() =>
                      sendJson('/api/admin/boards', 'PATCH', {
                        slug: board.slug,
                        goalId: existingId,
                      })
                    ).then(() => setExistingId(''))
                  }
                >
                  Use this goal
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
