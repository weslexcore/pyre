// The artifacts a person pinned, on the dashboard's home page: a row that
// scrolls sideways, leftmost first. Press and hold a card to pick it up and
// slide it to a new place (a finger or a mouse alike, so a tap or a click
// still opens it and a swipe still scrolls the row); with a keyboard, focus a
// card, press Space, move it with the arrow keys and press Space again. The
// new order is saved at once (/api/admin/artifact-pins). Pins change from
// any artifact's Pin button; this row follows them on the page it is on.

import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import {
  arrayMove,
  horizontalListSortingStrategy,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
} from '@dnd-kit/sortable';
import { type MouseEvent, useEffect, useRef, useState } from 'react';
import type { PinnedArtifact } from '@/lib/pyre-agent/artifact-pin-list';
import {
  ARTIFACT_KIND_LABELS,
  type ArtifactKind,
  artifactHref,
} from '@/lib/pyre-agent/artifact-types';
import { ArtifactIcon, CloseIcon } from '../ChatIcons';
import { saveArtifactPins, useArtifactPins } from './useArtifactPins';

/** How long a press is held before the card lifts. */
const HOLD_MS = 350;
/** How far a press may wander before it counts as a scroll, not a hold. */
const HOLD_TOLERANCE = 8;

export function PinnedArtifacts({ initial }: { initial: PinnedArtifact[] }) {
  const [items, setItems] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [initialIds] = useState(() => initial.map((item) => item.id));
  const ids = useArtifactPins(initialIds);
  /** Set while a card is lifted and just after, so the release is not also a click. */
  const draggedRef = useRef(false);

  // An artifact unpinned elsewhere on this page leaves the row; one pinned
  // elsewhere shows on the next visit (the row has only what the server sent).
  useEffect(() => {
    if (!ids) return;
    setItems((was) => ids.flatMap((id) => was.filter((item) => item.id === id)));
  }, [ids]);

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { delay: HOLD_MS, tolerance: HOLD_TOLERANCE } }),
    useSensor(TouchSensor, { activationConstraint: { delay: HOLD_MS, tolerance: HOLD_TOLERANCE } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      // Enter opens the card, as on any link; Space picks it up.
      keyboardCodes: { start: ['Space'], cancel: ['Escape'], end: ['Space', 'Enter'] },
    })
  );

  if (items.length === 0) return null;

  const save = async (next: PinnedArtifact[], before: PinnedArtifact[]) => {
    setItems(next);
    setError(null);
    try {
      await saveArtifactPins(next.map((item) => item.id));
    } catch (e) {
      setItems(before);
      setError(e instanceof Error ? e.message : 'Could not save the order');
    }
  };

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    // The click that follows a release lands within a frame; ignore it.
    setTimeout(() => {
      draggedRef.current = false;
    }, 0);
    if (!over || active.id === over.id) return;
    const from = items.findIndex((item) => item.id === active.id);
    const to = items.findIndex((item) => item.id === over.id);
    if (from < 0 || to < 0) return;
    const next = arrayMove(items, from, to);
    setAnnouncement(`${items[from].title} moved to position ${to + 1} of ${items.length}.`);
    void save(next, items);
  };

  const unpin = (id: string) =>
    void save(
      items.filter((item) => item.id !== id),
      items
    );

  return (
    <section aria-labelledby="pinned-artifacts-heading" data-testid="pinned-artifacts">
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <h2
          id="pinned-artifacts-heading"
          className="font-mono text-xs uppercase tracking-wide text-[var(--pyre-gold)]"
        >
          Pinned artifacts
        </h2>
        {items.length > 1 && (
          <p className="font-mono text-[10px] text-white/40">Press and hold to reorder</p>
        )}
      </div>
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragStart={() => {
          draggedRef.current = true;
        }}
        onDragCancel={() => {
          setTimeout(() => {
            draggedRef.current = false;
          }, 0);
        }}
        onDragEnd={onDragEnd}
      >
        <SortableContext
          items={items.map((item) => item.id)}
          strategy={horizontalListSortingStrategy}
        >
          <div className="-mx-4 overflow-x-auto overscroll-x-contain sm:mx-0">
            <ul className="flex w-max items-stretch gap-2 px-4 pb-2 sm:px-0">
              {items.map((item) => (
                <PinnedCard
                  key={item.id}
                  item={item}
                  draggedRef={draggedRef}
                  onUnpin={() => unpin(item.id)}
                />
              ))}
            </ul>
          </div>
        </SortableContext>
        <span className="sr-only" role="status">
          {announcement}
        </span>
      </DndContext>
      {error && (
        <p role="alert" className="mt-1 text-xs text-[var(--pyre-red)]">
          {error}
        </p>
      )}
    </section>
  );
}

function PinnedCard({
  item,
  draggedRef,
  onUnpin,
}: {
  item: PinnedArtifact;
  draggedRef: { current: boolean };
  onUnpin: () => void;
}) {
  const { setNodeRef, listeners, attributes, transform, transition, isDragging } = useSortable({
    id: item.id,
  });
  // Still a link to screen readers (dnd-kit would make it a button); its
  // instructions for moving it with the keyboard stay attached.
  const { role: _buttonRole, ...dragAttributes } = attributes;
  /** A long press on a phone opens the link menu; the hold is ours instead. */
  const touchRef = useRef(false);
  const label = ARTIFACT_KIND_LABELS[item.kind as ArtifactKind] ?? 'Artifact';
  return (
    <li
      ref={setNodeRef}
      style={{
        transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined,
        transition,
      }}
      className={`relative flex w-52 shrink-0 ${isDragging ? 'z-10' : ''}`}
    >
      <a
        href={artifactHref(item.id)}
        {...dragAttributes}
        {...listeners}
        aria-roledescription="pinned artifact"
        title={item.title}
        draggable={false}
        onPointerDown={(event) => {
          touchRef.current = event.pointerType === 'touch';
        }}
        onContextMenu={(event) => {
          if (touchRef.current) event.preventDefault();
        }}
        onClick={(event: MouseEvent) => {
          if (draggedRef.current) event.preventDefault();
        }}
        style={{ WebkitTouchCallout: 'none' }}
        className={`flex w-full select-none flex-col gap-1 rounded-lg border bg-white/[0.03] py-3 pr-9 pl-3 transition-colors focus-visible:outline-2 focus-visible:outline-[var(--pyre-gold)] ${
          isDragging
            ? 'scale-[1.03] cursor-grabbing border-[var(--pyre-gold)] bg-[var(--pyre-black)] shadow-xl shadow-black/60'
            : 'border-white/15 hover:border-[var(--pyre-gold)]/60'
        }`}
      >
        <span className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wide text-[var(--pyre-gold)]">
          <ArtifactIcon className="h-3.5 w-3.5" />
          {label}
        </span>
        <span className="line-clamp-2 text-sm text-[var(--pyre-creme)]">{item.title}</span>
        {item.ownerName && (
          <span className="truncate text-[11px] text-white/40">by {item.ownerName}</span>
        )}
      </a>
      <button
        type="button"
        aria-label={`Unpin ${item.title}`}
        title="Take it off the home page"
        onClick={onUnpin}
        className="absolute top-1.5 right-1.5 inline-flex h-7 w-7 items-center justify-center rounded text-white/35 transition-colors hover:bg-white/10 hover:text-white"
      >
        <CloseIcon className="h-3.5 w-3.5" />
      </button>
    </li>
  );
}
