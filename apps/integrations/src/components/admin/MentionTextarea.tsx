// A markdown textarea where typing `@` offers the people who can read what
// is being written — a message's audience, a note's readers, a board's
// holders (lib/mentions decides who; the caller fetches them). Picking one
// writes `@<email> ` into the text, which the server reads back as the
// mention (and notifies) and the page draws as the person's name. Sits on
// LinkTextarea, so markdown links keep their own page picker: the key
// handler here runs only for keys that picker didn't take.
//
// Arrow keys move, Enter or Tab picks, Escape hides the list until the next
// `@`. Picking is not needed: a name typed out after the `@` ("@Sam Lee",
// or a first name only one person has) becomes the mention by itself once
// something is typed after it, or the field is left — which is how it is
// done on a phone, where the list is awkward to reach. Used by every conversation field in the dashboard: message bodies and
// replies, shift notes and their replies, card and goal comments, incident
// follow-up notes.
import { type ComponentProps, useCallback, useEffect, useRef, useState } from 'react';
import {
  type MentionPerson,
  matchMentions,
  mentionQuery,
  mentionToken,
  resolveTypedMentions,
} from '@/lib/mentions';
import { LinkTextarea } from './LinkTextarea';
import { StaffAvatar } from './StaffAvatar';

/**
 * Leaving the field hides the list this long after, not at once: on a phone
 * the field is left by the very tap on a name in it, and that tap must land.
 */
const LEAVE_MS = 250;

type Props = Omit<ComponentProps<typeof LinkTextarea>, 'onChange'> & {
  onChange: (value: string) => void;
  /** Who may be named here. Empty draws a plain textarea. */
  people: readonly MentionPerson[];
};

export function MentionTextarea({
  id,
  value,
  onChange,
  people,
  disabled,
  maxLength,
  onBlur,
  onFocus,
  onSelect,
  onKeyDown,
  ref: outerRef,
  ...rest
}: Props) {
  const input = useRef<HTMLTextAreaElement | null>(null);
  // The textarea is needed here (to place the caret after a pick) and by a
  // host that focuses it (the quick-add modal), so one ref feeds both.
  const setRef = useCallback(
    (el: HTMLTextAreaElement | null) => {
      input.current = el;
      if (typeof outerRef === 'function') outerRef(el);
      else if (outerRef) outerRef.current = el;
    },
    [outerRef]
  );
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const query = mentionQuery(value, caret);
  const matches = query && !dismissed && !disabled ? matchMentions(people, query.query) : [];
  const selected = Math.min(active, Math.max(matches.length - 1, 0));
  const listId = id ? `${id}-mentions` : undefined;
  const leaving = useRef<number | undefined>(undefined);
  /** The text as it was when the field was left, before its typed names were resolved: a tap on the list works on that. */
  const left = useRef<{ value: string; caret: number } | null>(null);
  /** A finger or pointer is down on a name in the list: leaving the field for it does not hide the list. */
  const picking = useRef(false);
  useEffect(() => () => window.clearTimeout(leaving.current), []);

  /** Typed names written as mentions; the caret kept where it was in the words. */
  const resolve = (text: string, at?: number): string => {
    const resolved = resolveTypedMentions(text, people, at);
    if (resolved.text === text) return text;
    if (maxLength !== undefined && resolved.text.length > maxLength) return text;
    if (at !== undefined) {
      setCaret(resolved.caret);
      requestAnimationFrame(() => {
        if (document.activeElement === input.current) {
          input.current?.setSelectionRange(resolved.caret, resolved.caret);
        }
      });
    }
    return resolved.text;
  };

  const choose = (person: MentionPerson) => {
    window.clearTimeout(leaving.current);
    picking.current = false;
    const was = left.current ?? { value, caret };
    left.current = null;
    const query = mentionQuery(was.value, was.caret);
    if (!query) return;
    const token = mentionToken(person);
    const next = was.value.slice(0, query.start) + token + was.value.slice(was.caret);
    if (maxLength !== undefined && next.length > maxLength) return;
    onChange(next);
    setDismissed(true);
    const position = query.start + token.length;
    setCaret(position);
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(position, position);
    });
  };

  return (
    <div className="relative">
      <LinkTextarea
        {...rest}
        ref={setRef}
        id={id}
        value={value}
        disabled={disabled}
        maxLength={maxLength}
        aria-autocomplete={people.length > 0 ? 'list' : undefined}
        aria-controls={matches.length && listId ? listId : undefined}
        aria-activedescendant={matches.length && listId ? `${listId}-${selected}` : undefined}
        onBlur={(event) => {
          window.clearTimeout(leaving.current);
          // Resolved now, so a Send pressed next sends the mention.
          const resolved = resolve(value);
          if (resolved !== value) {
            left.current = { value, caret };
            onChange(resolved);
          }
          if (!picking.current) {
            leaving.current = window.setTimeout(() => {
              left.current = null;
              setDismissed(true);
            }, LEAVE_MS);
          }
          onBlur?.(event);
        }}
        onFocus={(event) => {
          window.clearTimeout(leaving.current);
          left.current = null;
          picking.current = false;
          setDismissed(false);
          onFocus?.(event);
        }}
        onSelect={(event) => {
          setCaret(event.currentTarget.selectionStart);
          onSelect?.(event);
        }}
        onChange={(next, event) => {
          if (event) setCaret(event.target.selectionStart);
          onChange(event ? resolve(next, event.target.selectionStart) : next);
          setActive(0);
          setDismissed(false);
        }}
        onKeyDown={(event) => {
          if (!matches.length || event.nativeEvent.isComposing) {
            onKeyDown?.(event);
            return;
          }
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            setDismissed(true);
          } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            setActive(
              (selected + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length
            );
          } else if (event.key === 'Enter' || event.key === 'Tab') {
            event.preventDefault();
            choose(matches[selected]);
          } else {
            onKeyDown?.(event);
          }
        }}
      />
      {matches.length > 0 && (
        <div
          id={listId}
          role="listbox"
          aria-label="Mention someone"
          className="absolute z-20 max-h-60 w-full overflow-auto rounded border border-white/20 bg-[var(--pyre-black)] p-1 shadow-lg"
        >
          {matches.map((person, index) => (
            <button
              key={person.email}
              id={listId ? `${listId}-${index}` : undefined}
              role="option"
              aria-selected={index === selected}
              type="button"
              tabIndex={-1}
              className={`flex w-full items-center gap-2.5 rounded px-3 py-2 text-left text-sm ${index === selected ? 'bg-white/15' : 'hover:bg-white/10'}`}
              onPointerDown={(event) => {
                event.preventDefault();
                picking.current = true;
              }}
              onPointerCancel={() => {
                picking.current = false;
              }}
              onPointerMove={() => setActive(index)}
              onClick={() => choose(person)}
            >
              <StaffAvatar email={person.email} name={person.name} size="md" />
              <span className="min-w-0">
                <span className="block text-white">{person.name}</span>
                <span className="block truncate text-xs text-white/50">{person.email}</span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
