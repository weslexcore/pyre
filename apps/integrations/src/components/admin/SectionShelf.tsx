// A page's things laid out under its sections (the boards index, the
// newsletters), and the controls to arrange them: drag a section's handle to
// reorder the headings, drag a thing's handle onto another thing or another
// section to move it, rename a heading in place, delete an empty one, add a
// new one. On the drag primitives the boards use (boards/dnd.tsx), so it works
// with a finger as well as a mouse.
//
// Live reordering is shown while dragging and persisted on drop as the whole
// order (the page's order route). The dropped order stands, and the handles
// stay live, while the write is out — the caller's reload behind it only
// confirms what is already on screen; a refused drop reloads, which puts
// everything back.

import { DndContext, DragOverlay, useDroppable } from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { type FormEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { EditIcon, TrashIcon } from '@/components/admin/ChatIcons';
import { formButtonClass } from '@/components/admin/ui';
import {
  groupBySection,
  moveBoardToSectionEnd,
  repositionBoard,
  repositionSection,
  sectionsInOrder,
} from '@/lib/boards/sections';
import { BOARD_LIMITS } from '@/lib/boards/types';
import { sendJson } from '@/lib/client/api';
import type { BoardRow, BoardSectionRow } from '@/lib/db';
import { boardCollisions, useBoardSensors } from './boards/dnd';
import { ConfirmDialog } from './ConfirmDialog';
import { inputBaseClass } from './goalsUi';

export type ShelfSection = Pick<BoardSectionRow, 'id' | 'name' | 'sort_order'>;
export type ShelfItem = Pick<BoardRow, 'id' | 'name' | 'section_id' | 'sort_order'>;

/** Where the arrangement is saved. */
export interface ShelfApi {
  /** POST { name }, PATCH { id, name }, DELETE ?id= */
  sections: string;
  /** PUT { sectionIds } or { sectionId, [itemIds]: ids } */
  order: string;
  itemIds: string;
}

export interface ShelfWords {
  /** The unnamed group's heading; null shows none. */
  loose: string | null;
  empty: string;
}

type Kind = 'section' | 'item';
const prefix = (kind: Kind, id: string) => `${kind}:${id}`;
const parse = (raw: unknown): { kind: Kind; id: string } | null => {
  const value = String(raw);
  const at = value.indexOf(':');
  if (at < 0) return null;
  const kind = value.slice(0, at);
  if (kind !== 'section' && kind !== 'item') return null;
  return { kind, id: value.slice(at + 1) };
};
/** The unnamed group's droppable id; it has no section row. */
const LOOSE = 'section:';

const handleClass =
  'flex h-8 w-7 shrink-0 touch-none items-center justify-center rounded text-white/35 hover:bg-white/10 hover:text-white enabled:cursor-grab enabled:active:cursor-grabbing disabled:opacity-30';

function Grip() {
  return (
    <svg width="14" height="18" viewBox="0 0 16 20" fill="currentColor" aria-hidden="true">
      <circle cx="5" cy="5" r="1.5" />
      <circle cx="11" cy="5" r="1.5" />
      <circle cx="5" cy="10" r="1.5" />
      <circle cx="11" cy="10" r="1.5" />
      <circle cx="5" cy="15" r="1.5" />
      <circle cx="11" cy="15" r="1.5" />
    </svg>
  );
}

export function SectionShelf<S extends ShelfSection, T extends ShelfItem>({
  sections,
  items,
  api,
  words,
  itemsClass,
  canManage,
  busy,
  looseFirst = false,
  addButton = true,
  renderItem,
  onChanged,
  onError,
}: {
  sections: S[];
  /** In display order. */
  items: T[];
  api: ShelfApi;
  words: ShelfWords;
  /** Lays out the things in one section. */
  itemsClass: string;
  canManage: boolean;
  busy: boolean;
  /** The unnamed group leads, and stays on the page as a place to drop even when empty. */
  looseFirst?: boolean;
  /** "Add section" under the shelf; off when the page has its own. */
  addButton?: boolean;
  /** One thing; `handle` is the drag grip to place with it, or null. */
  renderItem: (item: T, handle: ReactNode) => ReactNode;
  /** After anything was written; the caller reloads. */
  onChanged: () => Promise<void>;
  onError: (message: string) => void;
}) {
  // The live arrangement while dragging; reseeded whenever the server's
  // answer changes.
  const [liveSections, setLiveSections] = useState(() => sectionsInOrder(sections));
  const [liveItems, setLiveItems] = useState(items);
  useEffect(() => setLiveSections(sectionsInOrder(sections)), [sections]);
  useEffect(() => setLiveItems(items), [items]);

  const [dragging, setDragging] = useState<{ kind: Kind; id: string } | null>(null);
  const [renaming, setRenaming] = useState<S | null>(null);
  const [deleting, setDeleting] = useState<S | null>(null);
  const [addingSection, setAddingSection] = useState(false);
  const [saving, setSaving] = useState(false);
  const sensors = useBoardSensors();

  const groups = useMemo(() => {
    const all = groupBySection(liveSections, liveItems);
    if (!looseFirst) return all;
    return [
      all.find((group) => !group.section) ?? { section: null, boards: [] },
      ...all.filter((group) => group.section),
    ];
  }, [liveSections, liveItems, looseFirst]);
  const locked = busy || saving || !canManage;

  // `lock` holds the forms (add, rename, delete) against a second submit
  // while theirs is out; a drop never locks, since the page already shows
  // the order it asked for and the next drag should not have to wait.
  const write = async (run: () => Promise<unknown>, lock = true) => {
    if (lock) setSaving(true);
    try {
      await run();
      if (lock) await onChanged();
      else void onChanged();
    } catch (e) {
      onError(e instanceof Error ? e.message : 'That did not save');
      await onChanged();
    } finally {
      if (lock) setSaving(false);
    }
  };

  const onDragOver = ({
    active,
    over,
  }: {
    active: { id: unknown };
    over: { id: unknown } | null;
  }) => {
    const from = parse(active.id);
    const to = over ? parse(over.id) : null;
    if (!from || !to) return;
    if (from.kind === 'section') {
      if (to.kind === 'section' && to.id) {
        setLiveSections((current) => repositionSection(current, from.id, to.id));
      }
      return;
    }
    if (to.kind === 'item') setLiveItems((current) => repositionBoard(current, from.id, to.id));
    else setLiveItems((current) => moveBoardToSectionEnd(current, from.id, to.id || null));
  };

  const onDragEnd = ({ active }: { active: { id: unknown } }) => {
    const from = parse(active.id);
    setDragging(null);
    if (!from) return;
    if (from.kind === 'section') {
      void write(
        () =>
          sendJson(api.order, 'PUT', {
            sectionIds: liveSections.map((s) => s.id),
          }),
        false
      );
      return;
    }
    const moved = liveItems.find((item) => item.id === from.id);
    if (!moved) return;
    const sectionId = moved.section_id;
    void write(
      () =>
        sendJson(api.order, 'PUT', {
          sectionId,
          [api.itemIds]: liveItems
            .filter((item) => item.section_id === sectionId)
            .map((item) => item.id),
        }),
      false
    );
  };

  const addSection = async (name: string) => {
    await write(() => sendJson(api.sections, 'POST', { name }));
    setAddingSection(false);
  };

  const draggingSection =
    dragging?.kind === 'section' ? liveSections.find((s) => s.id === dragging.id) : null;
  const draggingItem =
    dragging?.kind === 'item' ? liveItems.find((b) => b.id === dragging.id) : null;

  return (
    <div className="space-y-6">
      <DndContext
        sensors={sensors}
        collisionDetection={boardCollisions}
        onDragStart={({ active }) => setDragging(parse(active.id))}
        onDragOver={onDragOver}
        onDragEnd={onDragEnd}
        onDragCancel={() => {
          setDragging(null);
          setLiveSections(sectionsInOrder(sections));
          setLiveItems(items);
        }}
      >
        <SortableContext
          items={liveSections.map((s) => prefix('section', s.id))}
          strategy={verticalListSortingStrategy}
        >
          {groups.map(({ section, boards: inSection }) => (
            <SectionBlock
              key={section?.id ?? 'loose'}
              section={section}
              items={inSection}
              words={words}
              itemsClass={itemsClass}
              canManage={canManage}
              locked={locked}
              dragging={dragging}
              renaming={renaming?.id === section?.id ? renaming : null}
              renderItem={renderItem}
              onRenameStart={() => section && setRenaming(section)}
              onRenameDone={async (name) => {
                const current = renaming;
                setRenaming(null);
                if (!current || !name || name === current.name) return;
                await write(() => sendJson(api.sections, 'PATCH', { id: current.id, name }));
              }}
              onDelete={() => section && setDeleting(section)}
            />
          ))}
        </SortableContext>

        <DragOverlay dropAnimation={null}>
          {draggingSection && (
            <div className="rounded border border-[var(--pyre-gold)] bg-[var(--pyre-black)] px-4 py-2 font-mono text-xs uppercase tracking-wide text-white shadow-xl">
              {draggingSection.name}
            </div>
          )}
          {draggingItem && (
            <div className="rounded border border-[var(--pyre-gold)] bg-[var(--pyre-black)] px-4 py-3 text-sm text-[var(--pyre-creme)] shadow-xl">
              {draggingItem.name}
            </div>
          )}
        </DragOverlay>
      </DndContext>

      {canManage &&
        addButton &&
        (addingSection ? (
          <NewSectionForm
            busy={saving}
            onAdd={addSection}
            onCancel={() => setAddingSection(false)}
          />
        ) : (
          <button type="button" className={formButtonClass} onClick={() => setAddingSection(true)}>
            Add section
          </button>
        ))}

      {deleting && (
        <ConfirmDialog
          title={`Delete the "${deleting.name}" section?`}
          body="It is empty, so nothing goes with it."
          confirmLabel="Delete section"
          danger
          busy={saving}
          onCancel={() => setDeleting(null)}
          onConfirm={() => {
            const id = deleting.id;
            setDeleting(null);
            void write(() => sendJson(`${api.sections}?id=${id}`, 'DELETE'));
          }}
        />
      )}
    </div>
  );
}

/** Names a new section. */
export function NewSectionForm({
  busy,
  onAdd,
  onCancel,
}: {
  busy: boolean;
  onAdd: (name: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState('');
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (draft.trim()) void onAdd(draft.trim());
  };
  return (
    <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
      <label className="sr-only" htmlFor={id}>
        Section name
      </label>
      <input
        ref={input}
        id={id}
        className={`${inputBaseClass} w-64 max-w-full`}
        type="text"
        maxLength={BOARD_LIMITS.sectionName}
        placeholder="Section name"
        value={draft}
        disabled={busy}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onCancel();
        }}
      />
      <button type="submit" className={formButtonClass} disabled={busy || !draft.trim()}>
        Add
      </button>
      <button type="button" className={formButtonClass} onClick={onCancel}>
        Cancel
      </button>
    </form>
  );
}

function SectionBlock<S extends ShelfSection, T extends ShelfItem>({
  section,
  items,
  words,
  itemsClass,
  canManage,
  locked,
  dragging,
  renaming,
  renderItem,
  onRenameStart,
  onRenameDone,
  onDelete,
}: {
  section: S | null;
  items: T[];
  words: ShelfWords;
  itemsClass: string;
  canManage: boolean;
  locked: boolean;
  dragging: { kind: Kind; id: string } | null;
  renaming: S | null;
  renderItem: (item: T, handle: ReactNode) => ReactNode;
  onRenameStart: () => void;
  onRenameDone: (name: string) => Promise<void>;
  onDelete: () => void;
}) {
  const id = section ? prefix('section', section.id) : LOOSE;
  const sortable = useSortable({ id, disabled: locked || !section });
  const drop = useDroppable({ id, disabled: locked });
  const [draft, setDraft] = useState(section?.name ?? '');
  const cancelled = useRef(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (renaming) {
      setDraft(renaming.name);
      cancelled.current = false;
      input.current?.focus();
      input.current?.select();
    }
  }, [renaming]);

  const receiving = dragging?.kind === 'item' && drop.isOver;
  const heading = section ? section.name : words.loose;
  const beingDragged = dragging?.kind === 'section' && section?.id === dragging.id;

  return (
    <section
      ref={(node) => {
        sortable.setNodeRef(node);
        drop.setNodeRef(node);
      }}
      style={{
        transform: sortable.transform
          ? `translate3d(${Math.round(sortable.transform.x)}px, ${Math.round(sortable.transform.y)}px, 0)`
          : undefined,
        transition: sortable.transition,
      }}
      className={`rounded border p-3 transition-colors ${
        receiving ? 'border-[var(--pyre-gold)]/60 bg-[var(--pyre-gold)]/5' : 'border-transparent'
      } ${beingDragged ? 'opacity-40' : ''}`}
    >
      <div className={heading === null ? 'hidden' : 'mb-3 flex items-center gap-2'}>
        {canManage && section && (
          <button
            ref={sortable.setActivatorNodeRef}
            type="button"
            className={handleClass}
            disabled={locked}
            aria-label={`Reorder ${section.name}`}
            {...sortable.attributes}
            {...sortable.listeners}
          >
            <Grip />
          </button>
        )}
        {renaming && section ? (
          <input
            ref={input}
            className={`${inputBaseClass} w-64 max-w-full py-1`}
            type="text"
            maxLength={BOARD_LIMITS.sectionName}
            value={draft}
            aria-label={`Rename ${section.name}`}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => {
              if (cancelled.current) {
                cancelled.current = false;
                void onRenameDone(section.name);
                return;
              }
              void onRenameDone(draft.trim());
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
              if (e.key === 'Escape') {
                cancelled.current = true;
                e.currentTarget.blur();
              }
            }}
          />
        ) : (
          <h2 className="min-w-0 break-words font-mono text-xs uppercase tracking-wide text-white/50">
            {heading}
          </h2>
        )}
        {canManage && section && !renaming && (
          <span className="flex items-center gap-2 font-mono text-[11px] text-white/35">
            <button
              type="button"
              className="hover:text-white/70"
              aria-label="rename"
              title="Rename"
              onClick={onRenameStart}
            >
              <EditIcon className="h-3.5 w-3.5" />
            </button>
            {items.length === 0 && (
              <button
                type="button"
                className="hover:text-[var(--pyre-red)]"
                aria-label="delete"
                title="Delete"
                onClick={onDelete}
              >
                <TrashIcon className="h-3.5 w-3.5" />
              </button>
            )}
          </span>
        )}
      </div>

      <SortableContext items={items.map((item) => prefix('item', item.id))}>
        <div className={itemsClass}>
          {items.map((item) => (
            <SortableItem key={item.id} item={item} canManage={canManage} locked={locked}>
              {renderItem}
            </SortableItem>
          ))}
        </div>
      </SortableContext>
      {items.length === 0 && (
        <p
          className={`rounded border border-dashed px-3 py-4 text-center font-mono text-xs ${
            dragging?.kind === 'item'
              ? 'border-white/25 text-white/50'
              : 'border-white/10 text-white/30'
          }`}
        >
          {dragging?.kind === 'item' ? 'Drop it here.' : words.empty}
        </p>
      )}
    </section>
  );
}

function SortableItem<T extends ShelfItem>({
  item,
  canManage,
  locked,
  children,
}: {
  item: T;
  canManage: boolean;
  locked: boolean;
  children: (item: T, handle: ReactNode) => ReactNode;
}) {
  const {
    setNodeRef,
    setActivatorNodeRef,
    attributes,
    listeners,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: prefix('item', item.id), disabled: locked });
  const handle = canManage ? (
    <button
      ref={setActivatorNodeRef}
      type="button"
      className={handleClass}
      disabled={locked}
      aria-label={`Move ${item.name}`}
      {...attributes}
      {...listeners}
    >
      <Grip />
    </button>
  ) : null;
  return (
    <div
      ref={setNodeRef}
      className={isDragging ? 'opacity-30' : undefined}
      style={{
        transform: transform
          ? `translate3d(${Math.round(transform.x)}px, ${Math.round(transform.y)}px, 0)`
          : undefined,
        transition,
      }}
    >
      {children(item, handle)}
    </div>
  );
}
