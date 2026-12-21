// The composer's options menu, in place of a bare paperclip: what this
// conversation may do. It attaches files, sets how the changes Pyre Agent
// proposes here are approved (the person's settings, ask first, or
// auto-approve), and switches groups of tools off for this chat
// (lib/pyre-agent/chat-capabilities). The choices are the conversation's own,
// kept with it in this browser, and go with every question from the next one
// sent. A chat not yet sent keeps them until it becomes a conversation.

import {
  type ChangeEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { FILE_ACCEPT } from '@/lib/knowledge/files';
import {
  APPROVAL_CHOICES,
  APPROVAL_MODES,
  type ApprovalMode,
  type ChatCapabilities,
  DEFAULT_CHAT_CAPABILITIES,
  isDefaultCapabilities,
  isToolGroup,
  parseChatCapabilities,
  TOOL_GROUP_CHOICES,
  type ToolGroup,
} from '@/lib/pyre-agent/chat-capabilities';
import { CheckIcon, PaperclipIcon, PlusIcon } from './ChatIcons';

const STORE_KEY = 'pyre-agent:chat-capabilities';
/** The most conversations remembered; the oldest go first. */
const MAX_STORED = 100;
const PREFERENCES_URL = '/api/admin/agent-preferences';

type Stored = Record<string, ChatCapabilities & { at: number }>;

function readAll(): Stored {
  try {
    const raw = JSON.parse(window.localStorage.getItem(STORE_KEY) ?? '{}') as unknown;
    return typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Stored) : {};
  } catch {
    return {};
  }
}

function readStored(conversationId: string): ChatCapabilities | null {
  const entry = readAll()[conversationId];
  return entry ? parseChatCapabilities(entry) : null;
}

/** Same-page listeners: the window and the full page can show one conversation. */
const listeners = new Set<(conversationId: string, caps: ChatCapabilities) => void>();

function writeStored(conversationId: string, caps: ChatCapabilities): void {
  try {
    const all = readAll();
    if (isDefaultCapabilities(caps)) {
      delete all[conversationId];
    } else {
      all[conversationId] = { ...caps, at: Date.now() };
      const ids = Object.keys(all);
      if (ids.length > MAX_STORED) {
        ids
          .sort((a, b) => (all[a]?.at ?? 0) - (all[b]?.at ?? 0))
          .slice(0, ids.length - MAX_STORED)
          .forEach((id) => {
            delete all[id];
          });
      }
    }
    window.localStorage.setItem(STORE_KEY, JSON.stringify(all));
  } catch {
    // Not remembered past this page, then.
  }
  for (const listener of listeners) listener(conversationId, caps);
}

/**
 * The choices of the conversation on screen (null: a chat not sent yet), how
 * to change them, and `adopt`, which hands a new chat's choices to the
 * conversation its first question made.
 */
export function useChatCapabilities(conversationId: string | null) {
  const [caps, setCapsState] = useState<ChatCapabilities>(DEFAULT_CHAT_CAPABILITIES);
  const capsRef = useRef(caps);
  capsRef.current = caps;
  const idRef = useRef(conversationId);
  idRef.current = conversationId;

  useEffect(() => {
    // A new chat starts from the defaults; a conversation from what it had.
    setCapsState(
      conversationId
        ? (readStored(conversationId) ?? DEFAULT_CHAT_CAPABILITIES)
        : DEFAULT_CHAT_CAPABILITIES
    );
    if (!conversationId) return;
    const onChange = (id: string, next: ChatCapabilities) => {
      if (id === conversationId) setCapsState(next);
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key !== STORE_KEY) return;
      setCapsState(readStored(conversationId) ?? DEFAULT_CHAT_CAPABILITIES);
    };
    listeners.add(onChange);
    window.addEventListener('storage', onStorage);
    return () => {
      listeners.delete(onChange);
      window.removeEventListener('storage', onStorage);
    };
  }, [conversationId]);

  const setCaps = useCallback((next: ChatCapabilities) => {
    capsRef.current = next;
    setCapsState(next);
    if (idRef.current) writeStored(idRef.current, next);
  }, []);

  const adopt = useCallback((id: string) => {
    if (readStored(id) === null) writeStored(id, capsRef.current);
  }, []);

  return { caps, setCaps, adopt };
}

/** What the menu needs from the person's settings: theirs, read once a page. */
interface AgentOptions {
  autoApprove: boolean;
  tools: ToolGroup[];
}

let optionsLoad: Promise<AgentOptions | null> | null = null;

function loadOptions(): Promise<AgentOptions | null> {
  optionsLoad ??= fetch(PREFERENCES_URL)
    .then(async (res) => {
      if (!res.ok) return null;
      const body = (await res.json()) as {
        preferences?: { autoApprove?: unknown };
        tools?: unknown;
      };
      return {
        autoApprove: body.preferences?.autoApprove === true,
        tools: Array.isArray(body.tools) ? body.tools.filter(isToolGroup) : [],
      };
    })
    .catch(() => null)
    .then((options) => {
      // A failed read is tried again the next time the menu opens.
      if (!options) optionsLoad = null;
      return options;
    });
  return optionsLoad;
}

const MENU_WIDTH = 288;
const EDGE = 8;

const itemClass =
  'flex w-full items-center gap-2.5 rounded px-2.5 py-1.5 text-left hover:bg-white/10 focus-visible:bg-white/10 focus-visible:outline-none';
const groupLabelClass =
  'px-2.5 pb-1 pt-2 font-mono text-[10px] uppercase tracking-wide text-white/45';

export function ChatOptionsMenu({
  caps,
  onChange,
  onPickFiles,
  disabled,
  filesDisabled,
}: {
  caps: ChatCapabilities;
  onChange: (caps: ChatCapabilities) => void;
  onPickFiles: (files: File[]) => void;
  disabled?: boolean;
  filesDisabled?: boolean;
}) {
  const menuId = useId();
  const button = useRef<HTMLButtonElement | null>(null);
  const menu = useRef<HTMLDivElement | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [options, setOptions] = useState<AgentOptions | null>(null);

  useEffect(() => {
    if (!open || options) return;
    let live = true;
    void loadOptions().then((loaded) => {
      if (live && loaded) setOptions(loaded);
    });
    return () => {
      live = false;
    };
  }, [open, options]);

  // A popover, because the voice panel clips what hangs out of it: drawn over
  // the page and placed over its button by hand.
  const place = () => {
    const at = button.current?.getBoundingClientRect();
    const el = menu.current;
    if (!at || !el) return;
    const left = at.left;
    el.style.left = `${Math.max(EDGE, Math.min(left, window.innerWidth - MENU_WIDTH - EDGE))}px`;
    el.style.bottom = `${window.innerHeight - at.top + 6}px`;
  };
  const placeRef = useRef(place);
  placeRef.current = place;
  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLElement>('[role^="menuitem"]:not([disabled])')?.focus();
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
      event.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([disabled])')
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

  const onFiles = (event: ChangeEvent<HTMLInputElement>) => {
    onPickFiles(Array.from(event.target.files ?? []));
    // The same file can be picked again after it was removed.
    event.target.value = '';
  };

  const chooseApproval = (approval: ApprovalMode) => onChange({ ...caps, approval });
  const toggleTool = (group: ToolGroup) =>
    onChange({
      ...caps,
      toolsOff: caps.toolsOff.includes(group)
        ? caps.toolsOff.filter((g) => g !== group)
        : [...caps.toolsOff, group],
    });

  const changed = !isDefaultCapabilities(caps);
  const approvalHint = (mode: ApprovalMode) =>
    mode === 'settings' && options
      ? `Auto-approve is ${options.autoApprove ? 'on' : 'off'} in your settings`
      : APPROVAL_CHOICES[mode].hint;
  const name = changed ? 'Chat options (changed for this chat)' : 'Chat options';

  return (
    <>
      <input
        ref={fileInput}
        type="file"
        multiple
        accept={FILE_ACCEPT}
        className="hidden"
        tabIndex={-1}
        aria-hidden="true"
        onChange={onFiles}
      />
      <button
        ref={button}
        type="button"
        aria-label={name}
        aria-haspopup="menu"
        aria-expanded={open}
        title={name}
        popoverTarget={menuId}
        className="relative shrink-0 rounded-lg p-1.5 text-white/50 transition-colors hover:text-white disabled:opacity-40"
        disabled={disabled}
      >
        <PlusIcon />
        {changed && (
          <span
            aria-hidden="true"
            className="absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-[var(--pyre-gold)]"
          />
        )}
      </button>
      <div
        ref={menu}
        id={menuId}
        popover="auto"
        role="menu"
        aria-label="Chat options"
        style={{ width: MENU_WIDTH }}
        className="fixed inset-auto m-0 max-h-[70vh] overflow-y-auto rounded-lg border border-white/15 bg-[var(--pyre-black)] p-1 text-[var(--pyre-creme)] shadow-xl shadow-black/60"
        onBeforeToggle={(event) => {
          if (event.newState === 'open') place();
        }}
        onToggle={(event) => setOpen(event.newState === 'open')}
        onKeyDown={onKeyDown}
      >
        <button
          type="button"
          role="menuitem"
          tabIndex={-1}
          className={`${itemClass} disabled:opacity-40`}
          disabled={filesDisabled}
          onClick={() => {
            close();
            fileInput.current?.click();
          }}
        >
          <PaperclipIcon className="h-4 w-4 shrink-0" />
          <span className="text-sm">Attach files</span>
        </button>

        <hr className="my-1 border-white/10" />
        {/* biome-ignore lint/a11y/useSemanticElements: a group of menu items, not a form fieldset */}
        <div role="group" aria-label="Approvals">
          <p aria-hidden="true" className={groupLabelClass}>
            Approvals in this chat
          </p>
          {APPROVAL_MODES.map((mode) => (
            <button
              key={mode}
              type="button"
              role="menuitemradio"
              aria-checked={caps.approval === mode}
              tabIndex={-1}
              className={itemClass}
              onClick={() => chooseApproval(mode)}
            >
              <span className="min-w-0 flex-1">
                <span className="block text-sm">{APPROVAL_CHOICES[mode].label}</span>
                <span className="block text-xs text-white/50">{approvalHint(mode)}</span>
              </span>
              {caps.approval === mode && (
                <CheckIcon className="h-3.5 w-3.5 shrink-0 text-[var(--pyre-gold)]" />
              )}
            </button>
          ))}
        </div>

        {options && options.tools.length > 0 && (
          <>
            <hr className="my-1 border-white/10" />
            {/* biome-ignore lint/a11y/useSemanticElements: a group of menu items, not a form fieldset */}
            <div role="group" aria-label="Tools">
              <p aria-hidden="true" className={groupLabelClass}>
                Tools in this chat
              </p>
              {options.tools.map((group) => {
                const on = !caps.toolsOff.includes(group);
                return (
                  <button
                    key={group}
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={on}
                    tabIndex={-1}
                    className={itemClass}
                    onClick={() => toggleTool(group)}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm">{TOOL_GROUP_CHOICES[group].label}</span>
                      <span className="block text-xs text-white/50">
                        {TOOL_GROUP_CHOICES[group].hint}
                      </span>
                    </span>
                    <span
                      aria-hidden="true"
                      className={`relative h-4 w-7 shrink-0 rounded-full transition-colors ${
                        on ? 'bg-[var(--pyre-gold)]/80' : 'bg-white/15'
                      }`}
                    >
                      <span
                        className={`absolute top-0.5 h-3 w-3 rounded-full bg-[var(--pyre-black)] transition-[left] ${
                          on ? 'left-3.5' : 'left-0.5'
                        }`}
                      />
                    </span>
                  </button>
                );
              })}
            </div>
          </>
        )}

        <hr className="my-1 border-white/10" />
        <a
          role="menuitem"
          tabIndex={-1}
          href="/admin/ask/settings"
          className={`${itemClass} text-xs text-white/60`}
        >
          Approval settings for every chat
        </a>
      </div>
    </>
  );
}
