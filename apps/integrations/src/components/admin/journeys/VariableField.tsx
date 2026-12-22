// A text input with an "Insert variable" menu above it. The menu explains each
// variable that works in that input, with an example, and puts the one clicked
// where the cursor was.

import {
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { ChevronDownIcon } from '@/components/admin/ChatIcons';
import { FieldLabel } from './Field';

export interface Variable {
  /** As it goes into the text: "{{firstName|there}}". */
  token: string;
  label: string;
  help?: string;
  example?: string;
}

export interface VariableGroup {
  title: string;
  /** How the group's values are chosen, or what happens without one. */
  note?: string;
  variables: readonly Variable[];
}

type TextBox = HTMLInputElement | HTMLTextAreaElement;

export interface VariableInputProps {
  id: string;
  ref: (el: TextBox | null) => void;
  value: string;
  onChange: (e: { target: { value: string } }) => void;
  onFocus: () => void;
}

export function VariableField({
  label,
  hideLabel = false,
  tip,
  size = 'small',
  className = '',
  value,
  onChange,
  groups,
  inputRef,
  children,
}: {
  /** Names the input, and its menu for screen readers. */
  label: string;
  /** Where the block's own heading already says it. */
  hideLabel?: boolean;
  tip?: string;
  size?: 'small' | 'large';
  className?: string;
  value: string;
  onChange: (value: string) => void;
  /** What works in this input; no menu when nothing does. */
  groups: readonly VariableGroup[];
  inputRef?: Ref<TextBox>;
  children: (props: VariableInputProps) => ReactNode;
}) {
  const id = useId();
  const box = useRef<TextBox | null>(null);
  // An input nobody has been in yet reports its cursor at the start.
  const visited = useRef(false);

  const insert = (token: string) => {
    const el = box.current;
    if (!el) return;
    const start = visited.current ? (el.selectionStart ?? el.value.length) : el.value.length;
    const end = visited.current ? (el.selectionEnd ?? start) : start;
    // Written at once, so the cursor can go after it now: a frame later it
    // could take the focus back from wherever the person went next.
    flushSync(() => onChange(el.value.slice(0, start) + token + el.value.slice(end)));
    el.focus();
    el.setSelectionRange(start + token.length, start + token.length);
  };

  return (
    <div className={`flex min-w-0 flex-col ${className}`}>
      <div
        className={`flex flex-wrap items-baseline justify-between gap-x-2 ${size === 'small' ? 'mb-1' : ''}`}
      >
        {size === 'large' ? (
          <FieldLabel label={label} tip={tip} htmlFor={id} />
        ) : (
          <label htmlFor={id} className={hideLabel ? 'sr-only' : 'text-xs text-white/60'}>
            {label}
          </label>
        )}
        {groups.some((g) => g.variables.length > 0) && (
          <VariableMenu field={label} groups={groups} onInsert={insert} />
        )}
      </div>
      {children({
        id,
        ref: (el) => {
          box.current = el;
          if (typeof inputRef === 'function') inputRef(el);
          else if (inputRef) inputRef.current = el;
        },
        value,
        onChange: (e) => onChange(e.target.value),
        onFocus: () => {
          visited.current = true;
        },
      })}
    </div>
  );
}

const MENU_WIDTH = 352;
/** Between the menu and the window's edge, and between it and its button. */
const EDGE = 8;
const GAP = 4;

function VariableMenu({
  field,
  groups,
  onInsert,
}: {
  field: string;
  groups: readonly VariableGroup[];
  onInsert: (token: string) => void;
}) {
  const menuId = useId();
  const button = useRef<HTMLButtonElement | null>(null);
  const menu = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);

  // A popover, so no card or block it opens from can cut it off. It is drawn
  // over the page, so it is placed by its button by hand: under it, or above
  // when there is more room there.
  const place = () => {
    const at = button.current?.getBoundingClientRect();
    const el = menu.current;
    if (!at || !el) return;
    const width = Math.min(MENU_WIDTH, window.innerWidth - 2 * EDGE);
    const below = window.innerHeight - at.bottom - GAP - EDGE;
    const above = at.top - GAP - EDGE;
    const under = below >= 320 || below >= above;
    el.style.width = `${width}px`;
    el.style.maxHeight = `${Math.min(440, under ? below : above)}px`;
    el.style.left = `${Math.max(EDGE, Math.min(at.right - width, window.innerWidth - width - EDGE))}px`;
    el.style.top = under ? `${at.bottom + GAP}px` : 'auto';
    el.style.bottom = under ? 'auto' : `${window.innerHeight - at.top + GAP}px`;
  };
  const placeRef = useRef(place);
  placeRef.current = place;
  useEffect(() => {
    if (!open) return;
    const follow = () => placeRef.current();
    window.addEventListener('resize', follow);
    window.addEventListener('scroll', follow, true);
    return () => {
      window.removeEventListener('resize', follow);
      window.removeEventListener('scroll', follow, true);
    };
  }, [open]);

  const close = () => menu.current?.hidePopover();
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Tab') {
      close();
      return;
    }
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]')
    );
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = {
      ArrowDown: (at + 1) % items.length,
      ArrowUp: (at - 1 + items.length) % items.length,
      Home: 0,
      End: items.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    items[next]?.focus();
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={`Insert variable: ${field}`}
        aria-haspopup="menu"
        aria-expanded={open}
        popoverTarget={menuId}
        className="-my-1 ml-auto inline-flex items-center gap-1 rounded px-1.5 py-1 text-xs text-white/55 transition-colors hover:bg-white/10 hover:text-white disabled:opacity-40"
      >
        Insert variable
        <ChevronDownIcon className="h-3 w-3" />
      </button>
      <div
        ref={menu}
        id={menuId}
        popover="auto"
        role="menu"
        aria-label={`Variables: ${field}`}
        className="fixed inset-auto m-0 overflow-y-auto overscroll-contain rounded-lg border border-white/15 bg-[var(--pyre-black)] p-1 text-[var(--pyre-creme)] shadow-xl shadow-black/60"
        onBeforeToggle={(event) => {
          if (event.newState !== 'open') return;
          // Filled before it is shown, or it flashes up empty.
          flushSync(() => setOpen(true));
          place();
        }}
        onToggle={(event) => {
          const shown = event.newState === 'open';
          setOpen(shown);
          // Only now: nothing in it can take focus until it is on the page.
          if (shown) {
            event.currentTarget
              .querySelector<HTMLElement>('[role="menuitem"]')
              ?.focus({ preventScroll: true });
          }
        }}
        onKeyDown={onKeyDown}
      >
        {open &&
          groups.map((group) => (
            // biome-ignore lint/a11y/useSemanticElements: a fieldset is for form fields; this groups menu items
            <div key={group.title} role="group" aria-label={group.title} className="pb-1">
              <p className="px-2.5 pt-2 text-xs font-semibold text-white/70">{group.title}</p>
              {group.note && (
                <p className="px-2.5 pt-0.5 pb-1 text-[11px] leading-snug text-white/45">
                  {group.note}
                </p>
              )}
              {group.variables.map(({ token, label, help, example }) => (
                <button
                  key={token}
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  className="block w-full rounded px-2.5 py-1.5 text-left hover:bg-white/10 focus-visible:bg-white/10 focus-visible:outline-none"
                  onClick={() => {
                    close();
                    onInsert(token);
                  }}
                >
                  <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                    <span className="text-sm">{label}</span>
                    <span className="font-mono text-[11px] text-[var(--pyre-gold)]">{token}</span>
                  </span>
                  {help && <span className="block text-xs text-white/55">{help}</span>}
                  {example && (
                    <span className="block text-xs text-white/40">For example: {example}</span>
                  )}
                </button>
              ))}
            </div>
          ))}
      </div>
    </>
  );
}
