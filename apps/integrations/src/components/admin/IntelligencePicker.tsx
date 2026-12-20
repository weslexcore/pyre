// Which model Pyre Agent answers with, chosen from an icon in the composer:
// beside the microphone while typing, beside the paperclip in voice chat. The
// icon's lit bars are the current level. The choice is this browser's, kept
// for next time, and goes with every question from the next one sent.

import {
  type KeyboardEvent,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  DEFAULT_INTELLIGENCE,
  INTELLIGENCE_CHOICES,
  INTELLIGENCES,
  type Intelligence,
  parseIntelligence,
} from '@/lib/knowledge/intelligence';
import { CheckIcon, IntelligenceIcon } from './ChatIcons';

const INTELLIGENCE_KEY = 'pyre-agent:intelligence';

// Shared by every chat on the page (the window and the full page), so a
// choice made in one shows in the other.
let current: Intelligence | null = null;
const listeners = new Set<() => void>();

function readIntelligence(): Intelligence {
  if (current === null) {
    try {
      current = parseIntelligence(window.localStorage.getItem(INTELLIGENCE_KEY));
    } catch {
      current = DEFAULT_INTELLIGENCE;
    }
  }
  return current;
}

function chooseIntelligence(intelligence: Intelligence): void {
  current = intelligence;
  try {
    if (intelligence === DEFAULT_INTELLIGENCE) window.localStorage.removeItem(INTELLIGENCE_KEY);
    else window.localStorage.setItem(INTELLIGENCE_KEY, intelligence);
  } catch {
    // Not remembered, then.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  // Chosen in another tab.
  const onStorage = (event: StorageEvent) => {
    if (event.key !== INTELLIGENCE_KEY && event.key !== null) return;
    current = null;
    listener();
  };
  listeners.add(listener);
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

/** The chosen level, and how to change it. */
export function useIntelligence(): [Intelligence, (intelligence: Intelligence) => void] {
  return [
    useSyncExternalStore(subscribe, readIntelligence, () => DEFAULT_INTELLIGENCE),
    chooseIntelligence,
  ];
}

const MENU_WIDTH = 248;
const EDGE = 8;

export function IntelligencePicker({
  intelligence,
  disabled,
  onChange,
}: {
  intelligence: Intelligence;
  disabled?: boolean;
  onChange: (intelligence: Intelligence) => void;
}) {
  const menuId = useId();
  const button = useRef<HTMLButtonElement | null>(null);
  const menu = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);

  // A popover, because the voice panel clips what hangs out of it: the menu is
  // drawn over the page, so it is placed over its button by hand.
  const place = () => {
    const at = button.current?.getBoundingClientRect();
    const el = menu.current;
    if (!at || !el) return;
    const left = at.left + at.width / 2 - MENU_WIDTH / 2;
    el.style.left = `${Math.max(EDGE, Math.min(left, window.innerWidth - MENU_WIDTH - EDGE))}px`;
    el.style.bottom = `${window.innerHeight - at.top + 6}px`;
  };
  const placeRef = useRef(place);
  placeRef.current = place;
  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    // A phone's keyboard going away moves the composer.
    const follow = () => placeRef.current();
    window.addEventListener('resize', follow);
    return () => window.removeEventListener('resize', follow);
  }, [open]);

  const close = () => menu.current?.hidePopover();
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      // Closes the menu, not the chat window around it.
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key === 'Tab') {
      close();
      return;
    }
    const items = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitemradio"]')
    );
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next =
      event.key === 'ArrowDown'
        ? (at + 1) % items.length
        : event.key === 'ArrowUp'
          ? (at - 1 + items.length) % items.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? items.length - 1
              : null;
    if (next === null) return;
    event.preventDefault();
    items[next]?.focus();
  };

  const name = `Intelligence: ${INTELLIGENCE_CHOICES[intelligence].label}`;
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={name}
        aria-haspopup="menu"
        aria-expanded={open}
        title={name}
        popoverTarget={menuId}
        className="shrink-0 rounded-lg p-1.5 text-white/50 transition-colors hover:text-white disabled:opacity-40"
        disabled={disabled}
      >
        <IntelligenceIcon level={INTELLIGENCES.indexOf(intelligence) + 1} />
      </button>
      <div
        ref={menu}
        id={menuId}
        popover="auto"
        role="menu"
        aria-label="Intelligence"
        style={{ width: MENU_WIDTH }}
        className="fixed inset-auto m-0 rounded-lg border border-white/15 bg-[var(--pyre-black)] p-1 text-[var(--pyre-creme)] shadow-xl shadow-black/60"
        onBeforeToggle={(event) => {
          if (event.newState === 'open') place();
        }}
        onToggle={(event) => setOpen(event.newState === 'open')}
        onKeyDown={onKeyDown}
      >
        {INTELLIGENCES.map((choice) => (
          <button
            key={choice}
            type="button"
            role="menuitemradio"
            aria-checked={choice === intelligence}
            tabIndex={choice === intelligence ? 0 : -1}
            className="flex w-full items-center gap-2.5 rounded px-2.5 py-2 text-left hover:bg-white/10 focus-visible:bg-white/10 focus-visible:outline-none"
            onClick={() => {
              onChange(choice);
              close();
            }}
          >
            <IntelligenceIcon
              level={INTELLIGENCES.indexOf(choice) + 1}
              className="h-4 w-4 shrink-0"
            />
            <span className="min-w-0 flex-1">
              <span className="block text-sm">{INTELLIGENCE_CHOICES[choice].label}</span>
              <span className="block text-xs text-white/50">
                {INTELLIGENCE_CHOICES[choice].model}: {INTELLIGENCE_CHOICES[choice].hint}
              </span>
            </span>
            {choice === intelligence && (
              <CheckIcon className="h-3.5 w-3.5 shrink-0 text-[var(--pyre-gold)]" />
            )}
          </button>
        ))}
      </div>
    </>
  );
}
