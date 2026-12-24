// The top of an opened card: the title, large and editable in place, and
// under it a row of quiet pickers — status, who is on it, when it is due
// (and whether it repeats). Each is a small chip that
// opens a menu, so the drawer's first screen is the card's body rather than
// a form of labelled selects.

import {
  createContext,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import {
  describeRepeat,
  nextRepeatDate,
  REPEAT_EVERY_MAX,
  REPEAT_PRESETS,
  REPEAT_UNITS,
  type RepeatRule,
  type RepeatUnit,
} from '@/lib/boards/recurrence';
import {
  describeChannels,
  formatReminderAt,
  hasPendingReminder,
  parseReminder,
  REMINDER_CHANNELS,
  recipientsForNewTime,
  reminderPresets,
  shortReminderLabel,
  wallClockOf,
} from '@/lib/boards/reminder';
import { BOARD_LIMITS } from '@/lib/boards/types';
import { formatYmd } from '@/lib/boards/validate';
import { useDismiss } from '@/lib/client/useDismiss';
import type { BoardCardRow, BoardColumnRow, ReminderChannel } from '@/lib/db';
import { type PeopleNames, personName } from '@/lib/sops/names';
import { CalendarIcon, MailIcon, ReminderIcon, TrashIcon } from '../ChatIcons';
import { AvatarStack, ColumnDot, inputBaseClass, inputClass, RepeatIcon } from '../goalsUi';
import { IconTip } from '../IconTip';
import { PersonFilter } from '../PersonFilter';
import { iconButtonClass } from '../ui';

/** The chip every picker opens from: quiet until hovered. */
const chipClass =
  'inline-flex min-h-8 items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.04] px-2.5 py-1 font-mono text-[11px] text-white/70 transition-colors hover:border-white/25 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--pyre-gold)] disabled:opacity-50';

const menuItemClass =
  'flex w-full items-center gap-2 rounded px-2 py-1.5 text-left font-mono text-xs text-white/80 hover:bg-white/5';

/** Breathing room kept between a menu and the edge of the viewport. */
const EDGE_MARGIN = 8;

/**
 * Set where the pickers sit in a scrolling box too small to hold their
 * menus — the create form in global search. Each menu then floats over
 * the page, pinned to its chip, instead of opening inside the box.
 */
export const FloatingPickers = createContext(false);

/**
 * A chip and the menu it opens. Escape and a press outside close the menu
 * without closing the drawer around it.
 */
function Picker({
  label,
  trigger,
  children,
  disabled = false,
  panelClassName = 'w-64',
  menus = false,
}: {
  /** What the chip is, for a screen reader: "Status: In progress". */
  label: string;
  trigger: ReactNode;
  children: (close: () => void) => ReactNode;
  disabled?: boolean;
  panelClassName?: string;
  /** It holds a dropdown of its own, which has to be able to hang out of it. */
  menus?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const floating = useContext(FloatingPickers);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(rootRef, open, close);

  // A floating menu is fixed to the viewport: under its chip, or above it
  // when there is more room there, and never wider or taller than the
  // screen. It follows the chip while anything behind it scrolls.
  const floatPanel = useCallback(() => {
    const panel = panelRef.current;
    const chip = buttonRef.current;
    if (!panel || !chip) return;
    const rect = chip.getBoundingClientRect();
    const viewportWidth = document.documentElement.clientWidth;
    const viewportHeight = window.innerHeight;
    const below = viewportHeight - rect.bottom - EDGE_MARGIN - 4;
    const above = rect.top - EDGE_MARGIN - 4;
    const up = panel.scrollHeight > below && above > below;
    panel.style.maxHeight = `${Math.max(up ? above : below, 120)}px`;
    panel.style.left = `${Math.min(
      Math.max(rect.left, EDGE_MARGIN),
      Math.max(EDGE_MARGIN, viewportWidth - EDGE_MARGIN - panel.offsetWidth)
    )}px`;
    panel.style.top = up ? '' : `${rect.bottom + 4}px`;
    panel.style.bottom = up ? `${viewportHeight - rect.top + 4}px` : '';
  }, []);

  useEffect(() => {
    if (!open || !floating) return;
    window.addEventListener('scroll', floatPanel, true);
    window.addEventListener('resize', floatPanel);
    return () => {
      window.removeEventListener('scroll', floatPanel, true);
      window.removeEventListener('resize', floatPanel);
    };
  }, [open, floating, floatPanel]);

  // Keep the menu on screen when its chip sits near the right edge.
  const positionPanel = useCallback(
    (panel: HTMLDivElement | null) => {
      panelRef.current = panel;
      if (!panel || !rootRef.current) return;
      if (floating) {
        floatPanel();
        return;
      }
      panel.style.transform = '';
      const viewport = document.documentElement.clientWidth;
      const left = rootRef.current.getBoundingClientRect().left;
      const rightmost = Math.max(EDGE_MARGIN, viewport - EDGE_MARGIN - panel.offsetWidth);
      const offset = Math.min(Math.max(left, EDGE_MARGIN), rightmost) - left;
      if (offset !== 0) panel.style.transform = `translateX(${offset}px)`;
    },
    [floating, floatPanel]
  );

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !open) return;
    // The drawer closes on Escape too; this one is the menu's.
    event.stopPropagation();
    setOpen(false);
    buttonRef.current?.focus();
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: catches Escape from inside the menu
    <div ref={rootRef} className="relative" onKeyDown={onKeyDown}>
      <button
        ref={buttonRef}
        type="button"
        className={chipClass}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        disabled={disabled}
        onClick={() => setOpen((on) => !on)}
      >
        {trigger}
      </button>
      {open && (
        <div
          id={panelId}
          ref={positionPanel}
          role="dialog"
          aria-label={label}
          className={`${floating ? 'fixed z-[60]' : 'absolute left-0 top-full z-30 mt-1'} ${
            menus && !floating
              ? ''
              : `overflow-y-auto overscroll-contain ${floating ? '' : 'max-h-[60vh]'}`
          } max-w-[calc(100vw-1rem)] rounded-lg border border-white/15 bg-[var(--pyre-black)] p-2 shadow-xl ${panelClassName}`}
        >
          {children(() => {
            setOpen(false);
            buttonRef.current?.focus();
          })}
        </div>
      )}
    </div>
  );
}

/** The card's title: a heading until pressed, then a field that grows with it. */
export function InlineTitle({
  id,
  value,
  finished,
  onChange,
}: {
  /** The heading's id, which names the drawer. */
  id: string;
  value: string;
  finished: boolean;
  /** Every keystroke; '' is never committed (the title snaps back instead). */
  onChange: (next: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const before = useRef(value);

  const fitHeight = useCallback(() => {
    const field = fieldRef.current;
    if (!field) return;
    field.style.height = 'auto';
    field.style.height = `${field.scrollHeight}px`;
  }, []);

  useEffect(() => {
    if (!editing) return;
    const field = fieldRef.current;
    if (!field) return;
    fitHeight();
    field.focus({ preventScroll: true });
    field.setSelectionRange(field.value.length, field.value.length);
  }, [editing, fitHeight]);

  const start = () => {
    before.current = value;
    setEditing(true);
  };
  const finish = () => {
    // A card always has a title: leaving it empty puts the last one back.
    if (!value.trim()) onChange(before.current);
    setEditing(false);
  };

  const tone = finished ? 'text-white/40 line-through' : 'text-[var(--pyre-creme)]';
  const type = 'text-xl font-semibold leading-snug sm:text-2xl';

  if (editing) {
    return (
      <>
        <span id={id} className="sr-only">
          {value || before.current}
        </span>
        <textarea
          ref={fieldRef}
          aria-label="Title"
          rows={1}
          maxLength={BOARD_LIMITS.title}
          className={`-mx-2 block w-[calc(100%+1rem)] resize-none overflow-hidden rounded-md border border-white/20 bg-white/[0.04] px-2 py-1 outline-none focus:border-[var(--pyre-gold)]/60 ${type} ${tone}`}
          value={value}
          onChange={(e) => {
            // A title is one line; a pasted newline becomes a space.
            onChange(e.target.value.replace(/\s*\n\s*/g, ' '));
            fitHeight();
          }}
          onBlur={finish}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              e.currentTarget.blur();
            } else if (e.key === 'Escape') {
              e.stopPropagation();
              onChange(before.current);
              setEditing(false);
            }
          }}
        />
      </>
    );
  }

  return (
    <h2 className="min-w-0">
      <button
        type="button"
        title="Edit the title"
        className={`-mx-2 block w-[calc(100%+1rem)] rounded-md border border-transparent px-2 py-1 text-left break-words hover:border-white/15 hover:bg-white/[0.03] ${type} ${tone}`}
        onClick={start}
      >
        <span id={id}>{value}</span>
        <span className="sr-only">, edit the title</span>
      </button>
    </h2>
  );
}

export function StatusPicker({
  columns,
  value,
  onChange,
}: {
  columns: BoardColumnRow[];
  value: string;
  onChange: (columnId: string) => void;
}) {
  const current = columns.find((column) => column.id === value);
  return (
    <Picker
      label={`Status: ${current?.label ?? 'none'}`}
      panelClassName="w-56"
      trigger={
        <>
          {current && <ColumnDot column={current} />}
          <span className="max-w-[10rem] truncate">{current?.label ?? 'Status'}</span>
          <Caret />
        </>
      }
    >
      {(close) => (
        <ul className="space-y-0.5">
          {columns.map((column) => (
            <li key={column.id}>
              <button
                type="button"
                aria-pressed={column.id === value}
                className={menuItemClass}
                onClick={() => {
                  onChange(column.id);
                  close();
                }}
              >
                <ColumnDot column={column} />
                <span className="flex-1">{column.label}</span>
                {column.id === value && <Check />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </Picker>
  );
}

export function AssigneePicker({
  owners,
  value,
  names,
  onChange,
  clears,
  onClearsChange,
}: {
  owners: { email: string; name: string }[];
  value: string[];
  names: (email: string) => string;
  onChange: (next: string[]) => void;
  /**
   * For a column, not a card: an empty list there means "leave the card's
   * assignees alone", so unassigning is a choice of its own — "No one".
   * Given, the picker offers it; picking a person turns it off (the parent's
   * onChange does that).
   */
  clears?: boolean;
  onClearsChange?: (on: boolean) => void;
}) {
  const forColumn = onClearsChange !== undefined;
  // The roster's name for someone just picked, before any response names them.
  const nameOf = (email: string) =>
    owners.find((owner) => owner.email === email)?.name ?? names(email);
  // Someone already on the card stays pickable even if the roster no longer lists them.
  const options = [
    ...owners,
    ...value
      .filter((email) => !owners.some((owner) => owner.email === email))
      .map((email) => ({ email, name: names(email) })),
  ];
  const toggle = (email: string) =>
    onChange(value.includes(email) ? value.filter((e) => e !== email) : [...value, email]);

  return (
    <Picker
      label={
        value.length > 0
          ? `Assignees: ${value.map(nameOf).join(', ')}`
          : forColumn
            ? clears
              ? 'Assignees: unassigns the card'
              : 'Assignees: left as they are'
            : 'Assignees: nobody'
      }
      trigger={
        forColumn && clears ? (
          <>
            <span
              aria-hidden="true"
              className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-dashed border-white/30 text-[11px] text-white/50"
            >
              –
            </span>
            <span className="text-white/70">No one</span>
          </>
        ) : value.length > 0 ? (
          <>
            <AvatarStack emails={value} names={nameOf} />
            {value.length === 1 && (
              <span className="max-w-[8rem] truncate">{nameOf(value[0])}</span>
            )}
          </>
        ) : (
          <>
            <span
              aria-hidden="true"
              className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-dashed border-white/30 text-[11px] text-white/50"
            >
              +
            </span>
            <span className="text-white/45">Assign</span>
          </>
        )
      }
    >
      {() => (
        <div>
          {forColumn && (
            <label className={`${menuItemClass} mb-0.5 cursor-pointer`}>
              <input
                type="checkbox"
                className="h-3.5 w-3.5 accent-[var(--pyre-red)]"
                checked={clears === true}
                onChange={(e) => onClearsChange(e.target.checked)}
              />
              <span className="flex-1 truncate">No one (unassigns the card)</span>
            </label>
          )}
          {options.length === 0 ? (
            <p className="px-2 py-1.5 text-xs text-white/40">Nobody to assign yet.</p>
          ) : (
            <ul className="space-y-0.5">
              {options.map((owner) => (
                <li key={owner.email}>
                  <label className={`${menuItemClass} cursor-pointer`}>
                    <input
                      type="checkbox"
                      className="h-3.5 w-3.5 accent-[var(--pyre-red)]"
                      checked={value.includes(owner.email)}
                      onChange={() => toggle(owner.email)}
                    />
                    <AvatarStack emails={[owner.email]} names={() => owner.name} />
                    <span className="flex-1 truncate">{owner.name}</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          {(value.length > 0 || (forColumn && clears)) && (
            <button
              type="button"
              className="mt-1 w-full rounded border border-white/10 px-2 py-1 font-mono text-[10px] uppercase tracking-wide text-white/50 hover:text-white"
              onClick={() => (forColumn ? onClearsChange(false) : onChange([]))}
            >
              {forColumn ? 'Leave assignees as they are' : 'Unassign everyone'}
            </button>
          )}
        </div>
      )}
    </Picker>
  );
}

/** Which repeat choice a rule is: a preset's index, 'custom', or 'never'. */
function repeatChoiceOf(rule: RepeatRule | null): string {
  if (!rule) return 'never';
  const index = REPEAT_PRESETS.findIndex(
    (preset) => preset.rule.every === rule.every && preset.rule.unit === rule.unit
  );
  return index >= 0 ? String(index) : 'custom';
}

export function DuePicker({
  value,
  repeat,
  today,
  onDateChange,
  onRepeatChange,
}: {
  value: string;
  repeat: RepeatRule | null;
  today: string;
  onDateChange: (next: string) => void;
  /** `delay` is how long to wait before saving — typing a number waits. */
  onRepeatChange: (next: RepeatRule | null, delay: number) => void;
}) {
  const dateId = useId();
  const repeatId = useId();
  const [custom, setCustom] = useState(() => repeatChoiceOf(repeat) === 'custom');
  const choice = custom ? 'custom' : repeatChoiceOf(repeat);
  const overdue = value !== '' && value < today;
  const tone = !value
    ? 'text-white/45'
    : overdue
      ? 'text-[var(--pyre-red)]'
      : value === today
        ? 'text-[var(--pyre-gold)]'
        : '';

  const label = value
    ? `Due ${formatYmd(value)}${repeat ? `, repeats ${describeRepeat(repeat).toLowerCase()}` : ''}`
    : repeat
      ? `Repeats ${describeRepeat(repeat).toLowerCase()}, no date`
      : 'Due date: none';

  const setRule = (rule: RepeatRule | null, delay = 0) => {
    // A repeat counts from a date; a card that had none starts today.
    if (rule && !value) onDateChange(today);
    onRepeatChange(rule, delay);
  };

  return (
    <Picker
      label={label}
      panelClassName="w-72"
      trigger={
        <span className={`inline-flex items-center gap-1.5 ${tone}`}>
          {repeat ? <RepeatIcon className="h-3 w-3" /> : <CalendarIcon className="h-3 w-3" />}
          <span>{value ? formatYmd(value) : 'Due date'}</span>
        </span>
      }
    >
      {() => (
        <div className="space-y-3 p-1">
          <div>
            <label
              className="mb-1 block font-mono text-[10px] uppercase tracking-wide text-white/45"
              htmlFor={dateId}
            >
              {repeat ? 'Next due' : 'Due'}
            </label>
            <div className="flex items-center gap-2">
              <input
                id={dateId}
                className={`${inputBaseClass} min-w-0 flex-1`}
                type="date"
                value={value}
                onChange={(e) => {
                  // A repeating card needs a date to count from; clearing it stops the repeat.
                  if (!e.target.value && repeat) onRepeatChange(null, 0);
                  onDateChange(e.target.value);
                }}
              />
              {value && (
                <button
                  type="button"
                  className="rounded border border-white/10 px-2 py-1.5 font-mono text-[10px] uppercase tracking-wide text-white/50 hover:text-white"
                  onClick={() => {
                    if (repeat) onRepeatChange(null, 0);
                    setCustom(false);
                    onDateChange('');
                  }}
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          <div>
            <label
              className="mb-1 block font-mono text-[10px] uppercase tracking-wide text-white/45"
              htmlFor={repeatId}
            >
              Repeat
            </label>
            <select
              id={repeatId}
              className={`${inputClass}`}
              value={choice}
              onChange={(e) => {
                const next = e.target.value;
                if (next === 'never') {
                  setCustom(false);
                  setRule(null);
                } else if (next === 'custom') {
                  setCustom(true);
                  setRule(repeat ?? { every: 2, unit: 'week' });
                } else {
                  setCustom(false);
                  setRule(REPEAT_PRESETS[Number(next)].rule);
                }
              }}
            >
              <option value="never">Does not repeat</option>
              {REPEAT_PRESETS.map((preset, index) => (
                <option key={preset.label} value={String(index)}>
                  {preset.label}
                </option>
              ))}
              <option value="custom">Custom…</option>
            </select>
            {custom && repeat && (
              <div className="mt-2 flex items-center gap-2 font-mono text-xs text-white/60">
                <span>Every</span>
                <input
                  aria-label="Repeat every"
                  className={`${inputBaseClass} w-16`}
                  type="number"
                  min={1}
                  max={REPEAT_EVERY_MAX}
                  value={repeat.every}
                  onChange={(e) => {
                    const every = Math.round(Number(e.target.value));
                    if (!Number.isFinite(every) || every < 1 || every > REPEAT_EVERY_MAX) return;
                    setRule({ ...repeat, every }, 600);
                  }}
                />
                <select
                  aria-label="Repeat unit"
                  className={`${inputBaseClass} min-w-0 flex-1`}
                  value={repeat.unit}
                  onChange={(e) => setRule({ ...repeat, unit: e.target.value as RepeatUnit })}
                >
                  {REPEAT_UNITS.map((unit) => (
                    <option key={unit} value={unit}>
                      {repeat.every === 1 ? unit : `${unit}s`}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {repeat && (
              <p className="mt-2 text-xs text-white/40">
                When it is finished, it goes back to do again, due{' '}
                {formatYmd(nextRepeatDate(value || today, repeat, today))}.
              </p>
            )}
          </div>
        </div>
      )}
    </Picker>
  );
}

/** What the card route takes: a time, how it arrives, and who it is for. */
export interface ReminderChange {
  /** A wall-clock time (Eastern) or an ISO instant. */
  at: string;
  channels: ReminderChannel[];
  /** Left out, it is for whoever saves it. */
  emails?: string[];
}

const CHANNELS: Record<
  ReminderChannel,
  { label: string; Icon: (props: { className?: string }) => ReactNode }
> = {
  notification: { label: 'Notification (inbox and push)', Icon: ReminderIcon },
  email: { label: 'Email', Icon: MailIcon },
};

/**
 * When to be reminded about the card: quick picks, a date and time on the
 * bathhouse's clock, how it arrives, and who it is for. It goes off once
 * (lib/boards/reminders). A card holds one reminder, so a new time replaces
 * the one waiting; the picker shows whose that is.
 */
export function ReminderPicker({
  card,
  people,
  remindable,
  viewerEmail,
  onChange,
}: {
  card: Pick<
    BoardCardRow,
    'remind_at' | 'remind_channels' | 'remind_emails' | 'remind_set_by' | 'reminded_at'
  >;
  people: PeopleNames;
  /** Who can open the board, and so be reminded about a card on it. */
  remindable: { email: string; name: string }[];
  viewerEmail: string;
  onChange: (next: ReminderChange | null) => void;
}) {
  const timeId = useId();
  const errorId = useId();
  const pending = hasPendingReminder(card);
  const me = viewerEmail.trim().toLowerCase();
  const nameOf = (email: string) => (email === me ? 'You' : personName(email, people));

  // Ticked before a time is picked, the channels live here. Keyed on what the
  // card says, not on the array: every save brings the card back as new.
  const saved = card.remind_channels.join();
  const [channels, setChannels] = useState<ReminderChannel[]>(card.remind_channels);
  useEffect(() => setChannels(REMINDER_CHANNELS.filter((c) => saved.includes(c))), [saved]);

  // So do the people. Once a reminder is waiting, they are the card's.
  const [picked, setPicked] = useState<string[] | null>(null);
  const emails = pending ? card.remind_emails : (picked ?? (me ? [me] : []));

  // The time as it is typed. Half a time is still a time ("1" on the way to
  // "12"), so it is saved with Set, not on every change.
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new time on the card drops the draft
  useEffect(() => {
    setDraft(null);
    setError(null);
    setPicked(null);
  }, [card.remind_at]);

  const label = pending
    ? `Reminder ${formatReminderAt(card.remind_at)}, by ${describeChannels(card.remind_channels)}, for ${card.remind_emails.map(nameOf).join(', ')}`
    : card.remind_at
      ? `Reminder went off ${formatReminderAt(card.remind_at)}; set another`
      : 'Reminder: none';

  /**
   * Save, unless the route would refuse it: a refused change stays in the
   * drawer's queue and holds up every later edit.
   */
  const save = (at: string, how: ReminderChannel[], who: string[]): boolean => {
    const next = { at, channels: how, ...(who.length > 0 ? { emails: who } : {}) };
    const parsed = parseReminder(next);
    setError(parsed.ok ? null : parsed.error);
    if (parsed.ok) onChange(next);
    return parsed.ok;
  };
  const pickTime = (at: string) =>
    save(at, channels, pending ? recipientsForNewTime(card, viewerEmail) : emails);

  // The viewer first, then everyone else who could be reminded, and anyone
  // who already is even if they can no longer open the board.
  const names = new Map(remindable.map((who) => [who.email, who.name]));
  const choices = [...new Set([...(me ? [me] : []), ...names.keys(), ...emails])].map((email) => ({
    value: email,
    email,
    name: names.get(email) ?? personName(email, people),
  }));

  return (
    <Picker
      label={label}
      panelClassName="w-72"
      menus
      trigger={
        <span
          className={`inline-flex items-center gap-1.5 ${pending ? 'text-[var(--pyre-gold)]' : 'text-white/45'}`}
        >
          <ReminderIcon className="h-3 w-3" />
          <span>{pending ? shortReminderLabel(card.remind_at) : 'Remind'}</span>
        </span>
      }
    >
      {(close) => (
        <div className="space-y-3 p-1">
          <div className="flex flex-wrap gap-1.5">
            {reminderPresets().map((preset) => (
              <button
                key={preset.label}
                type="button"
                className="rounded border border-white/10 px-2 py-1 font-mono text-[11px] text-white/70 hover:border-white/25 hover:text-white"
                onClick={() => {
                  if (pickTime(preset.at)) close();
                }}
              >
                {preset.label}
              </button>
            ))}
          </div>
          <div>
            <label
              className="mb-1 block font-mono text-[10px] uppercase tracking-wide text-white/45"
              htmlFor={timeId}
            >
              Remind at (Eastern)
            </label>
            <div className="flex items-center gap-2">
              <input
                id={timeId}
                className={`${inputBaseClass} min-w-0 flex-1`}
                type="datetime-local"
                value={draft ?? (pending ? wallClockOf(card.remind_at) : '')}
                aria-invalid={error !== null}
                aria-describedby={error ? errorId : undefined}
                onChange={(e) => {
                  setDraft(e.target.value);
                  setError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter' || !draft) return;
                  e.preventDefault();
                  if (pickTime(draft)) close();
                }}
              />
              {draft ? (
                <button
                  type="button"
                  className="rounded border border-[var(--pyre-gold)]/50 px-2 py-1.5 font-mono text-[10px] uppercase tracking-wide text-[var(--pyre-gold)] hover:border-[var(--pyre-gold)]"
                  onClick={() => {
                    if (pickTime(draft)) close();
                  }}
                >
                  Set
                </button>
              ) : (
                pending && (
                  <IconTip label="Clear the reminder">
                    <button
                      type="button"
                      aria-label="Clear the reminder"
                      className={`${iconButtonClass} h-9 w-9`}
                      onClick={() => {
                        onChange(null);
                        close();
                      }}
                    >
                      <TrashIcon />
                    </button>
                  </IconTip>
                )
              )}
            </div>
            {error && (
              <p id={errorId} role="alert" className="mt-1 text-xs text-red-300">
                {error}
              </p>
            )}
          </div>
          <div className="flex items-center gap-2">
            {REMINDER_CHANNELS.map((channel) => {
              const { label: name, Icon } = CHANNELS[channel];
              const on = channels.includes(channel);
              return (
                <IconTip key={channel} label={name}>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={on}
                    aria-label={name}
                    // At least one way to arrive: the last one on stays on.
                    aria-disabled={on && channels.length === 1}
                    className={`${iconButtonClass} h-9 w-9 ${
                      on
                        ? '!border-[var(--pyre-gold)] !bg-[var(--pyre-gold)]/15 !text-[var(--pyre-gold)]'
                        : ''
                    }`}
                    onClick={() => {
                      const next = REMINDER_CHANNELS.filter((c) =>
                        c === channel ? !on : channels.includes(c)
                      );
                      if (next.length === 0) return;
                      if (!pending || save(card.remind_at, next, emails)) setChannels(next);
                    }}
                  >
                    <Icon />
                  </button>
                </IconTip>
              );
            })}
            <PersonFilter
              picking="Who to remind"
              people={choices}
              selected={new Set(emails)}
              className="h-9"
              onChange={(next) => {
                const who = [...next];
                if (pending) save(card.remind_at, channels, who);
                else setPicked(who);
              }}
            />
          </div>
          {card.remind_at && !pending && (
            <p className="text-xs text-white/40">
              The last reminder went off {formatReminderAt(card.remind_at)}.
            </p>
          )}
        </div>
      )}
    </Picker>
  );
}

function Caret() {
  return (
    <span aria-hidden="true" className="text-[9px] text-white/35">
      ▾
    </span>
  );
}

function Check() {
  return (
    <span aria-hidden="true" className="text-[var(--pyre-gold)]">
      ✓
    </span>
  );
}
