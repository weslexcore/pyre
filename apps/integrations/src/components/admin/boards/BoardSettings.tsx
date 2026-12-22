// The board's own shape: its name, what it calls a card, whether its cards
// belong on All Tasks, who a new card is assigned to and when it is due, and
// its columns — each of which can name who a card moving into it is handed
// to — and, at the bottom, the two things that take a board off the index:
// archiving it and deleting it.
//
// Columns are edited as a list and saved as a list — the route reconciles by
// key, so renaming a column keeps its cards, and removing one deletes it if
// it is empty and archives it if anything is sitting in it, rather than
// taking the cards with it. "Remove" here means "take it off the list", and
// the server decides whether the row can actually go. A new column's key is
// minted from its first label and kept through edits.
//
// The SOPs linked to the board sit under the form (BoardSopLinks), saved
// on their own as each is linked or removed.
//
// A goal is edited where it is shown, at the top of the board (BoardGoal).
// A board without one shows nothing there, so setting its first goal is
// here, under Goal (SetBoardGoal).
//
// Fields — the questions a card on this board answers — are edited the same
// way, as a list saved whole, and reordered the same way, by dragging the
// handles (ColumnOrder). A field's kind can be changed after the fact: the
// save puts every answer already on the cards through the new kind and
// clears what will not go — a "maybe" in a field that has become a date.
// Files are the exception, since those answers name real uploads, and so
// are linked cards, whose answers name cards on another board (their extra
// settings are LinkFieldSettings), and so are checklists, whose answers are
// a card's own list and who ticked what (their default list and the column a
// finished card moves to are ChecklistSettings). A removed field is deleted
// with its answers on every card, after a confirm; a retired (archived) one
// stops being asked on new cards and stays on the cards that answered it.

import { type Ref, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { TrashIcon } from '@/components/admin/ChatIcons';
import { formButtonClass } from '@/components/admin/ui';
import { columnKeyOf, isLastOpenColumn } from '@/lib/boards/columns';
import { defaultDueRuleOf } from '@/lib/boards/default-due';
import { formBuilderHref } from '@/lib/boards/forms';
import type { ColumnKind, FieldKind } from '@/lib/boards/types';
import {
  BOARD_LIMITS,
  BOARDS_HREF,
  COLUMN_KIND_LABELS,
  COLUMN_KINDS,
  FIELD_KIND_LABELS,
  FIELD_KINDS,
  GOALS_BOARD_SLUG,
  kindHasOptions,
  kindIsDated,
  kindIsTime,
} from '@/lib/boards/types';
import { sendJson } from '@/lib/client/api';
import { useCachedJson } from '@/lib/client/cachedJson';
import type { BoardColumnRow, BoardFieldRow, BoardRow, GoalRow } from '@/lib/db';
import { type PeopleNames, personName } from '@/lib/sops/names';
import { ConfirmDialog } from '../ConfirmDialog';
import {
  cardClass,
  dangerButtonClass,
  inputBaseClass,
  inputClass,
  labelClass,
  SectionTitle,
  selectBaseClass,
} from '../goalsUi';
import { LinkTextarea } from '../LinkTextarea';
import { SetBoardGoal } from './BoardGoal';
import { BoardSopLinks } from './BoardSopLinks';
import { AssigneePicker } from './CardMeta';
import { ColumnOrder } from './ColumnOrder';
import { DefaultDueSetting } from './DefaultDueSetting';
import { type LinkDraft, LinkFieldSettings } from './LinkFieldSettings';
import { useCardAutosave } from './useCardAutosave';

export interface BoardSettingsResult {
  board: BoardRow;
  columns: BoardColumnRow[];
  fields: BoardFieldRow[];
}

export interface BoardSettingsHandle {
  flush: () => Promise<boolean>;
}

interface ColumnDraft {
  key: string;
  label: string;
  kind: ColumnKind;
  /** Who a card moving in is handed to; [] leaves its assignees alone. */
  assigneeEmails: string[];
  /** A card moving in is unassigned from everyone; only with no assigneeEmails. */
  clearsAssignees: boolean;
  archived: boolean;
}

interface FieldDraft {
  /** Stable identity while the field is being edited. */
  id: string;
  key: string;
  label: string;
  kind: FieldKind;
  /** One option per line or comma; parsed by the route. */
  options: string;
  hint: string;
  showOnCard: boolean;
  showLabelOnCard: boolean;
  /** Only a date field can be one; the checkbox renders for nothing else. */
  showOnCalendar: boolean;
  /** The key of the time field that times it; '' is an all-day entry. */
  calendarTimeKey: string;
  /** Only a checklist has one: the default list, as markdown. */
  checklistMd: string;
  /** Only a checklist: the column key a finished card moves to; '' stays put. */
  checklistDoneColumn: string;
  archived: boolean;
}

/** A field draft carries the link settings too; they mean something only for card_link. */
type FieldDraftWithLink = FieldDraft & LinkDraft;

export function BoardSettings({
  board,
  columns,
  fields,
  cardCount,
  owners,
  people,
  busy = false,
  hasGoal = true,
  unattachedGoals = [],
  mutate,
  onSaved,
  onSopsSaved,
  ref,
}: {
  board: BoardRow;
  columns: BoardColumnRow[];
  fields: BoardFieldRow[];
  /** How many cards a delete would take with it. */
  cardCount: number;
  /** Who a card can be assigned to. */
  owners: { email: string; name: string }[];
  people: PeopleNames;
  busy?: boolean;
  /** Without a goal, the settings offer to set one (SetBoardGoal). */
  hasGoal?: boolean;
  /** Open goals no board serves yet, for a board without one. */
  unattachedGoals?: GoalRow[];
  /** Runs a write and reloads the board — how a goal set here reaches the board. */
  mutate?: (run: () => Promise<unknown>) => Promise<void>;
  onSaved: (result: BoardSettingsResult) => void;
  /** The linked SOPs changed; the board refetches what its viewer may see. */
  onSopsSaved: () => void;
  ref?: Ref<BoardSettingsHandle>;
}) {
  const [name, setName] = useState(board.name);
  const [description, setDescription] = useState(board.description);
  const [cardNoun, setCardNoun] = useState(board.card_noun);
  const [includeInAllTasks, setIncludeInAllTasks] = useState(board.include_in_all_tasks);
  const [dueOnCalendar, setDueOnCalendar] = useState(board.due_on_calendar);
  const [defaultAssignees, setDefaultAssignees] = useState(board.default_assignee_emails ?? []);
  const [defaultDue, setDefaultDue] = useState(() => defaultDueRuleOf(board));
  const [drafts, setDrafts] = useState<ColumnDraft[]>(() =>
    [...columns]
      .sort((a, b) => a.sort_order - b.sort_order)
      .map((column) => ({
        key: column.key,
        label: column.label,
        kind: column.kind,
        assigneeEmails: column.assignee_emails ?? [],
        clearsAssignees: column.clears_assignees ?? false,
        archived: column.archived,
      }))
  );
  const [fieldDrafts, setFieldDrafts] = useState<FieldDraftWithLink[]>(() =>
    [...fields]
      .sort((a, b) => a.sort_order - b.sort_order)
      .map((field) => ({
        id: field.key,
        key: field.key,
        label: field.label,
        kind: field.kind,
        options: field.options.join(', '),
        hint: field.hint ?? '',
        showOnCard: field.show_on_card,
        showLabelOnCard: field.show_label_on_card !== false,
        showOnCalendar: field.show_on_calendar,
        calendarTimeKey: field.calendar_time_key ?? '',
        checklistMd: field.checklist_md ?? '',
        checklistDoneColumn: field.checklist_done_column ?? '',
        archived: field.archived,
        linkBoardId: field.link_board_id ?? '',
        linkColumns: field.link_columns ?? [],
        linkMultiple: field.link_multiple ?? false,
        linkInverse: null,
      }))
  );
  // The boards a link field can point at: the index, which a manager — the
  // only one who sees these settings — has in full.
  const boardList = useCachedJson<{ boards: BoardRow[] }>(
    fieldDrafts.some((draft) => draft.kind === 'card_link') ? '/api/admin/boards' : null
  );
  const savedByKey = new Map(fields.map((field) => [field.key, field]));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<'archive' | 'delete' | null>(null);
  // A saved field's remove asks first: it takes the answers off every card.
  const [removingField, setRemovingField] = useState<FieldDraftWithLink | null>(null);

  const nextFieldId = useRef(0);
  const [newFieldKind, setNewFieldKind] = useState<FieldKind>('text');

  const setFieldDraft = (index: number, patch: Partial<FieldDraftWithLink>) =>
    setFieldDrafts((current) =>
      current.map((draft, i) => (i === index ? { ...draft, ...patch } : draft))
    );

  const removeFieldDraft = (index: number) =>
    setFieldDrafts((current) => current.filter((_, i) => i !== index));

  const addField = () =>
    setFieldDrafts((current) => [
      ...current,
      {
        id: `new-${nextFieldId.current++}`,
        key: columnKeyOf(
          'New field',
          current.map((draft) => draft.key)
        ),
        label: 'New field',
        kind: newFieldKind,
        options: '',
        hint: '',
        showOnCard: false,
        showLabelOnCard: true,
        showOnCalendar: false,
        calendarTimeKey: '',
        checklistMd: '',
        checklistDoneColumn: '',
        archived: false,
        linkBoardId: '',
        linkColumns: [],
        linkMultiple: false,
        linkInverse: null,
      },
    ]);

  const setDraft = (index: number, patch: Partial<ColumnDraft>) =>
    setDrafts((current) =>
      current.map((draft, i) => (i === index ? { ...draft, ...patch } : draft))
    );

  const removeDraft = (index: number) =>
    setDrafts((current) => current.filter((_, i) => i !== index));

  const addColumn = () =>
    setDrafts((current) => [
      ...current,
      {
        key: columnKeyOf(
          'New column',
          current.map((draft) => draft.key)
        ),
        label: 'New column',
        kind: 'open',
        assigneeEmails: [],
        clearsAssignees: false,
        archived: false,
      },
    ]);

  const autosave = useCardAutosave(async (patch) => {
    const result = await sendJson<BoardSettingsResult>('/api/admin/boards', 'PATCH', {
      slug: board.slug,
      ...patch,
    });
    onSaved(result);
  });
  useImperativeHandle(ref, () => ({ flush: autosave.flush }));

  // Compare individual settings so a rename never rewrites an unchanged
  // column or field list. The shared queue preserves edits during a request.
  const snapshot = JSON.stringify({
    name,
    description,
    cardNoun,
    includeInAllTasks,
    dueOnCalendar,
    defaultAssigneeEmails: defaultAssignees,
    defaultDue,
    columns: drafts.map((draft, index) => ({ ...draft, sortOrder: (index + 1) * 10 })),
    // A link field goes out once it knows its board: until then there is
    // nothing the route could save, and holding it back keeps the rest of
    // the list saving while the board is being picked.
    fields: fieldDrafts
      .filter((draft) => draft.kind !== 'card_link' || draft.linkBoardId)
      .map(({ id: _id, linkBoardId, linkInverse, ...draft }, index) => ({
        ...draft,
        linkBoardId: linkBoardId || null,
        // Asked for only until the pair exists; after that the route ignores it.
        linkInverse: savedByKey.get(draft.key)?.link_inverse_field_id ? null : linkInverse,
        sortOrder: (index + 1) * 10,
      })),
  });
  const previous = useRef(snapshot);
  const schedule = useRef(autosave.schedule);
  schedule.current = autosave.schedule;
  useEffect(() => {
    if (previous.current === snapshot) return;
    const before = JSON.parse(previous.current);
    const after = JSON.parse(snapshot);
    const patch = Object.fromEntries(
      Object.entries(after).filter(
        ([key, value]) => JSON.stringify(value) !== JSON.stringify(before[key])
      )
    );
    previous.current = snapshot;
    schedule.current(patch);
  }, [snapshot]);

  const settingsSaving = autosave.status === 'pending' || autosave.status === 'saving';

  const toggleArchived = async () => {
    if (!(await autosave.flush())) return;
    setSaving(true);
    setError(null);
    try {
      const result = await sendJson<BoardSettingsResult>('/api/admin/boards', 'PATCH', {
        slug: board.slug,
        archived: !board.archived,
      });
      onSaved(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not change that');
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!(await autosave.flush())) return;
    setSaving(true);
    setError(null);
    try {
      await sendJson(`/api/admin/boards?slug=${encodeURIComponent(board.slug)}`, 'DELETE');
      window.location.assign(BOARDS_HREF);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not delete the board');
      setSaving(false);
    }
  };

  const isTasksBoard = board.slug === GOALS_BOARD_SLUG;
  const nounPlural = `${cardNoun}s`;

  return (
    <section className={cardClass}>
      <SectionTitle note={board.slug}>Board settings</SectionTitle>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label className={labelClass} htmlFor="board-name">
            Name
          </label>
          <input
            id="board-name"
            className={inputClass}
            type="text"
            maxLength={BOARD_LIMITS.name}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div>
          <label className={labelClass} htmlFor="board-noun">
            One card is a…
          </label>
          <input
            id="board-noun"
            className={inputClass}
            type="text"
            maxLength={BOARD_LIMITS.cardNoun}
            value={cardNoun}
            onChange={(e) => setCardNoun(e.target.value)}
          />
        </div>
      </div>

      <div className="mt-4">
        <label className={labelClass} htmlFor="board-description">
          Description
        </label>
        <input
          id="board-description"
          className={inputClass}
          type="text"
          maxLength={BOARD_LIMITS.description}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </div>

      <div className="mt-4 space-y-2">
        <label className="flex items-center gap-2 text-sm text-white/70">
          <input
            type="checkbox"
            checked={includeInAllTasks}
            onChange={(e) => setIncludeInAllTasks(e.target.checked)}
          />
          Show these cards on All Tasks
        </label>
        <p className="ml-6 text-xs text-white/35">
          On for work we owe; off for a pipeline, where forty open leads would drown the twelve
          things that need doing this week.
        </p>
        <label className="flex items-center gap-2 text-sm text-white/70">
          <input
            type="checkbox"
            checked={dueOnCalendar}
            onChange={(e) => setDueOnCalendar(e.target.checked)}
          />
          Show card due dates on the calendar
        </label>
        <p className="ml-6 text-xs text-white/35">
          On for work with deadlines; off where a follow-up date is noise beside the dates the cards
          are really about.
        </p>
      </div>

      <div className="mt-4">
        <span className={labelClass}>Assign new {nounPlural} to</span>
        <AssigneePicker
          owners={owners}
          value={defaultAssignees}
          names={(email) => personName(email, people)}
          onChange={setDefaultAssignees}
        />
        <p className="mt-1 text-xs text-white/35">
          Every new {cardNoun} — added here, from a form, or from the web — lands on these people
          unless whoever adds it picks someone else, or its column has assignees of its own.
        </p>
      </div>

      <div className="mt-4">
        <DefaultDueSetting value={defaultDue} nounPlural={nounPlural} onChange={setDefaultDue} />
      </div>

      {!hasGoal && mutate && (
        <div className="mt-5 border-t border-white/10 pt-4">
          <SectionTitle note="what this board is for">Goal</SectionTitle>
          <SetBoardGoal
            board={board}
            owners={owners}
            unattachedGoals={unattachedGoals}
            busy={busy}
            mutate={mutate}
          />
        </div>
      )}

      <div className="mt-5 border-t border-white/10 pt-4">
        <SectionTitle note="renaming keeps the cards">Columns</SectionTitle>
        <ColumnOrder items={drafts} disabled={busy || saving} onChange={setDrafts}>
          {(draft, index) => (
            <div key={draft.key} className="flex min-w-0 flex-wrap items-center gap-2">
              <input
                className={`${inputBaseClass} min-w-0 grow basis-48`}
                type="text"
                maxLength={BOARD_LIMITS.columnLabel}
                value={draft.label}
                aria-label={`Label for ${draft.key}`}
                onChange={(e) => setDraft(index, { label: e.target.value })}
              />
              <select
                className={`${selectBaseClass} w-32 shrink-0`}
                value={draft.kind}
                aria-label={`Kind for ${draft.key}`}
                onChange={(e) => setDraft(index, { kind: e.target.value as ColumnKind })}
              >
                {COLUMN_KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {COLUMN_KIND_LABELS[kind]}
                  </option>
                ))}
              </select>
              <div className="shrink-0">
                <AssigneePicker
                  owners={owners}
                  value={draft.assigneeEmails}
                  names={(email) => personName(email, people)}
                  onChange={(next) =>
                    setDraft(index, {
                      assigneeEmails: next,
                      clearsAssignees: next.length > 0 ? false : draft.clearsAssignees,
                    })
                  }
                  clears={draft.clearsAssignees}
                  onClearsChange={(on) =>
                    setDraft(
                      index,
                      on
                        ? { clearsAssignees: true, assigneeEmails: [] }
                        : { clearsAssignees: false }
                    )
                  }
                />
              </div>
              <label className="flex shrink-0 items-center gap-1.5 px-1 text-xs text-white/50">
                <input
                  type="checkbox"
                  checked={draft.archived}
                  onChange={(e) => setDraft(index, { archived: e.target.checked })}
                />
                archive
              </label>
              <button
                type="button"
                className="shrink-0 px-1 text-white/40 hover:text-[var(--pyre-red)] disabled:opacity-30"
                disabled={isLastOpenColumn(drafts, draft.key)}
                aria-label={`Remove ${draft.label}`}
                title="Remove"
                onClick={() => removeDraft(index)}
              >
                <TrashIcon />
              </button>
            </div>
          )}
        </ColumnOrder>
        <button type="button" className={`${formButtonClass} mt-2`} onClick={addColumn}>
          Add column
        </button>
        <p className="mt-2 text-xs text-white/35">
          A {cardNoun} moved into a column with assignees is handed to them, in place of whoever had
          it; one set to No one is unassigned; a column with neither leaves it with whoever had it.
          A removed column is deleted if it is empty and archived if it still holds cards.
        </p>
      </div>

      <div className="mt-5 border-t border-white/10 pt-4">
        <SectionTitle note="what a card asks">Fields</SectionTitle>
        {fieldDrafts.length === 0 && <p className="mb-2 text-xs text-white/35">No fields yet.</p>}
        <ColumnOrder
          items={fieldDrafts}
          disabled={busy || saving}
          onChange={setFieldDrafts}
          help="Drag the handles to reorder fields, or focus a handle and use the up and down arrow keys. The card drawer follows this order."
          helpId="field-order-help"
        >
          {(draft, index) => (
            <div className="space-y-2 rounded border border-white/10 p-3">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <input
                  className={`${inputBaseClass} min-w-0 grow basis-48`}
                  type="text"
                  maxLength={BOARD_LIMITS.fieldLabel}
                  value={draft.label}
                  aria-label={`Label for ${draft.key}`}
                  onChange={(e) => setFieldDraft(index, { label: e.target.value })}
                />
                <select
                  className={`${selectBaseClass} w-32 shrink-0 disabled:opacity-60`}
                  value={draft.kind}
                  // Files and links are the kinds that cannot be traded for
                  // another: their answers name uploads or other cards, and
                  // nothing else can hold them.
                  disabled={draft.kind === 'files' || lockedLink(draft) || lockedChecklist(draft)}
                  title={
                    draft.kind === 'files'
                      ? 'A files field keeps its type'
                      : lockedLink(draft)
                        ? 'A linked cards field keeps its type'
                        : lockedChecklist(draft)
                          ? 'A checklist keeps its type'
                          : 'Answers already on the cards are re-read as this type; what does not fit is cleared'
                  }
                  aria-label={`Kind for ${draft.key}`}
                  onChange={(e) => setFieldDraft(index, { kind: e.target.value as FieldKind })}
                >
                  {FIELD_KINDS.filter(
                    // A saved field can't become a link or a checklist: it
                    // has answers of another shape already.
                    (kind) =>
                      (kind !== 'card_link' && kind !== 'checklist') ||
                      !savedByKey.has(draft.key) ||
                      draft.kind === kind
                  ).map((kind) => (
                    <option key={kind} value={kind}>
                      {FIELD_KIND_LABELS[kind]}
                    </option>
                  ))}
                </select>
                <label className="flex shrink-0 items-center gap-1.5 px-1 text-xs text-white/50">
                  <input
                    type="checkbox"
                    checked={draft.showOnCard}
                    onChange={(e) => setFieldDraft(index, { showOnCard: e.target.checked })}
                  />
                  on card
                </label>
                {draft.showOnCard && (
                  <label className="flex shrink-0 items-center gap-1.5 px-1 text-xs text-white/50">
                    <input
                      type="checkbox"
                      checked={draft.showLabelOnCard}
                      aria-label={`Show label for ${draft.label} on cards`}
                      onChange={(e) => setFieldDraft(index, { showLabelOnCard: e.target.checked })}
                    />
                    show label
                  </label>
                )}
                {kindIsDated(draft.kind) && (
                  <label className="flex shrink-0 items-center gap-1.5 px-1 text-xs text-white/50">
                    <input
                      type="checkbox"
                      checked={draft.showOnCalendar}
                      onChange={(e) =>
                        setFieldDraft(index, {
                          showOnCalendar: e.target.checked,
                          // Unchecking takes the pairing with it, so a hidden
                          // field can never be saved still naming a time.
                          calendarTimeKey: e.target.checked ? draft.calendarTimeKey : '',
                        })
                      }
                    />
                    on calendar
                  </label>
                )}
                <label className="flex shrink-0 items-center gap-1.5 px-1 text-xs text-white/50">
                  <input
                    type="checkbox"
                    checked={draft.archived}
                    onChange={(e) => setFieldDraft(index, { archived: e.target.checked })}
                  />
                  retire
                </label>
                <button
                  type="button"
                  className="shrink-0 px-1 text-white/40 hover:text-[var(--pyre-red)]"
                  aria-label={`Remove ${draft.label}`}
                  title="Remove"
                  onClick={() =>
                    savedByKey.has(draft.key) ? setRemovingField(draft) : removeFieldDraft(index)
                  }
                >
                  <TrashIcon />
                </button>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {kindHasOptions(draft.kind) && (
                  <input
                    className={inputClass}
                    type="text"
                    placeholder="Options, comma-separated"
                    value={draft.options}
                    aria-label={`Options for ${draft.label}`}
                    onChange={(e) => setFieldDraft(index, { options: e.target.value })}
                  />
                )}
                <input
                  className={inputClass}
                  type="text"
                  maxLength={BOARD_LIMITS.fieldHint}
                  placeholder="Hint shown under the field (optional)"
                  value={draft.hint}
                  aria-label={`Hint for ${draft.label}`}
                  onChange={(e) => setFieldDraft(index, { hint: e.target.value })}
                />
              </div>
              {draft.kind === 'card_link' && (
                <LinkFieldSettings
                  draft={draft}
                  label={draft.label}
                  boardName={name}
                  boards={boardList.data?.boards ?? []}
                  saved={savedByKey.get(draft.key)}
                  onChange={(patch) => setFieldDraft(index, patch)}
                />
              )}
              {draft.kind === 'checklist' && (
                <ChecklistSettings
                  draft={draft}
                  columns={drafts.filter((column) => !column.archived)}
                  onChange={(patch) => setFieldDraft(index, patch)}
                />
              )}
              {draft.kind === 'date' && draft.showOnCalendar && (
                <CalendarTiming
                  draft={draft}
                  companions={fieldDrafts.filter(
                    (other) => other.id !== draft.id && kindIsTime(other.kind) && !other.archived
                  )}
                  onChange={(calendarTimeKey) => setFieldDraft(index, { calendarTimeKey })}
                />
              )}
            </div>
          )}
        </ColumnOrder>
        <div className="mt-2 flex items-center gap-2">
          <select
            className={selectBaseClass}
            aria-label="New field type"
            value={newFieldKind}
            onChange={(e) => setNewFieldKind(e.target.value as FieldKind)}
          >
            {FIELD_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {FIELD_KIND_LABELS[kind]}
              </option>
            ))}
          </select>
          <button type="button" className={formButtonClass} onClick={addField}>
            Add field
          </button>
        </div>
        <p className="mt-2 text-xs text-white/35">
          Choose a field's type before adding it; retire it and add a new one to change it. A
          retired field is not asked on new {nounPlural} but stays on the ones that answered it; a
          removed field is deleted, along with its answers on every {cardNoun}. A date field marked
          "on calendar" draws its answers on the board's calendar — pick a time field beside it and
          each entry gets a time as well as a day; a date & time field brings its own. A linked
          cards field picks cards from another board (or this one), and can show the same links on
          that board too. A checklist gives every card a list to work through, and can move the card
          on once it is done.
        </p>
      </div>

      <div className="mt-5 border-t border-white/10 pt-4">
        <SectionTitle note={`how a ${cardNoun} arrives from outside`}>Form</SectionTitle>
        <p className="text-xs text-white/35">
          A board can put a form in front of people — anyone with the link, or signed-in staff — and
          each submission becomes a {cardNoun} in the first open column.
        </p>
        <a className={`${formButtonClass} mt-2 inline-block`} href={formBuilderHref(board.slug)}>
          Open the form builder
        </a>
      </div>

      <BoardSopLinks slug={board.slug} onSaved={onSopsSaved} />

      {(error || autosave.error) && (
        <p role="alert" className="mt-3 text-sm text-[var(--pyre-red)]">
          {error || autosave.error}
        </p>
      )}
      <div className="mt-4 flex items-center justify-end gap-2">
        <p role="status" className="text-xs text-white/50">
          {autosave.error
            ? 'Changes could not be saved.'
            : settingsSaving
              ? 'Saving…'
              : 'All changes saved'}
        </p>
        {autosave.error && (
          <button type="button" className={formButtonClass} onClick={() => void autosave.flush()}>
            Retry
          </button>
        )}
      </div>

      <div className="mt-5 border-t border-white/10 pt-4">
        <SectionTitle note="off the index">Archive or delete</SectionTitle>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={formButtonClass}
            disabled={busy || saving}
            onClick={() => setConfirming('archive')}
          >
            {board.archived ? 'Unarchive board' : 'Archive board'}
          </button>
          {!isTasksBoard && (
            <button
              type="button"
              className={dangerButtonClass}
              disabled={busy || saving}
              onClick={() => setConfirming('delete')}
            >
              Delete board
            </button>
          )}
        </div>
        <p className="mt-2 text-xs text-white/35">
          {isTasksBoard
            ? 'Archiving hides the board under the index and keeps everything. The Tasks board cannot be deleted: All Tasks files its quick-adds here.'
            : `Archiving hides the board under the index and keeps everything. Deleting erases the board, its ${nounPlural}, and their history; the goal stays.`}
        </p>
      </div>

      {confirming === 'archive' && (
        <ConfirmDialog
          title={board.archived ? `Unarchive "${board.name}"?` : `Archive "${board.name}"?`}
          body={
            board.archived
              ? 'The board comes back to the top of the index.'
              : `The board moves under Archived on the index. Its ${nounPlural} and its goal stay exactly as they are.`
          }
          confirmLabel={board.archived ? 'Unarchive' : 'Archive'}
          busy={busy || saving}
          onCancel={() => setConfirming(null)}
          onConfirm={() => {
            setConfirming(null);
            void toggleArchived();
          }}
        />
      )}

      {confirming === 'delete' && (
        <ConfirmDialog
          title={`Delete "${board.name}"?`}
          body={`Deletes the board and its ${cardCount} ${cardCount === 1 ? cardNoun : nounPlural}, their notes and history. This cannot be undone. The goal stays and can be picked up by another board.`}
          confirmLabel="Delete board"
          danger
          busy={busy || saving}
          onCancel={() => setConfirming(null)}
          onConfirm={() => {
            setConfirming(null);
            void remove();
          }}
        />
      )}
      {removingField && (
        <ConfirmDialog
          title={`Remove "${removingField.label}"?`}
          body={`Deletes the field and its answers from every ${cardNoun} on this board. This cannot be undone. To stop asking it on new ${nounPlural} but keep the answers, retire it instead.`}
          confirmLabel="Remove field"
          danger
          onCancel={() => setRemovingField(null)}
          onConfirm={() => {
            const gone = removingField.id;
            setRemovingField(null);
            setFieldDrafts((current) => current.filter((draft) => draft.id !== gone));
          }}
        />
      )}
    </section>
  );
}

/** A saved checklist: its answers are lists worked through, so its kind stays put. */
function lockedChecklist(draft: FieldDraft): boolean {
  return draft.kind === 'checklist' && !draft.id.startsWith('new-');
}

/**
 * A checklist's default list — what every card on the board starts from —
 * and the column a card moves to once its list is finished. Only live
 * columns are offered; one archived after it was picked stays selected and
 * says so, and simply stops moving cards.
 */
function ChecklistSettings({
  draft,
  columns,
  onChange,
}: {
  draft: FieldDraft;
  columns: ColumnDraft[];
  onChange: (patch: Partial<FieldDraft>) => void;
}) {
  const mdId = `checklist-md-${draft.id}`;
  const columnId = `checklist-column-${draft.id}`;
  const known = columns.some((column) => column.key === draft.checklistDoneColumn);
  return (
    <div className="space-y-2">
      <div>
        <label className="mb-1 block text-xs text-white/50" htmlFor={mdId}>
          Default checklist
        </label>
        <LinkTextarea
          id={mdId}
          className={`${inputClass} min-h-28 font-mono text-xs`}
          rows={Math.min(14, Math.max(4, draft.checklistMd.split('\n').length + 1))}
          maxLength={BOARD_LIMITS.checklist}
          placeholder={'- [ ] Contract signed\n- [!] W-9 received\n- [ ] Intro call booked'}
          value={draft.checklistMd}
          onChange={(next) => onChange({ checklistMd: next })}
        />
        <p className="mt-1 text-xs text-white/35">
          Markdown, like an SOP: “- [ ]” for an item, “- [!]” for one that must be checked off and
          can’t be skipped; indent two spaces to nest. Every card starts from this list and can edit
          its own copy.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-xs text-white/50" htmlFor={columnId}>
          When every item is done, move the card to
        </label>
        <select
          id={columnId}
          className={`${selectBaseClass} w-auto max-w-56`}
          value={draft.checklistDoneColumn}
          onChange={(e) => onChange({ checklistDoneColumn: e.target.value })}
        >
          <option value="">Leave it where it is</option>
          {columns.map((column) => (
            <option key={column.key} value={column.key}>
              {column.label}
            </option>
          ))}
          {draft.checklistDoneColumn && !known && (
            <option value={draft.checklistDoneColumn}>
              {draft.checklistDoneColumn} (archived)
            </option>
          )}
        </select>
      </div>
    </div>
  );
}

/** A saved link field: its answers are links, so its kind stays put. */
function lockedLink(draft: FieldDraft): boolean {
  return draft.kind === 'card_link' && !draft.id.startsWith('new-');
}

/**
 * Which time field times a date field on the calendar. Its own line rather
 * than a sixth control on the field row, which is already four wide before a
 * phone gets to it.
 *
 * "All day" is a real answer, not an absence: a rental with a date and no
 * agreed time belongs on that day regardless.
 */
function CalendarTiming({
  draft,
  companions,
  onChange,
}: {
  draft: FieldDraft;
  companions: FieldDraft[];
  onChange: (calendarTimeKey: string) => void;
}) {
  const labelId = `calendar-time-${draft.id}`;

  if (companions.length === 0) {
    return (
      <p className="text-xs text-white/35">
        On the calendar, all day. Add a time or time-range field to this board to give it a time.
      </p>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-xs text-white/50" id={labelId}>
        Timed by
      </span>
      <select
        className={`${selectBaseClass} w-auto max-w-56`}
        aria-labelledby={labelId}
        value={draft.calendarTimeKey}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">All day</option>
        {companions.map((companion) => (
          <option key={companion.id} value={companion.key}>
            {companion.label}
          </option>
        ))}
      </select>
    </div>
  );
}
