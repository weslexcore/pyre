// Pyre Agent from any admin page: a launcher in the bottom-right corner that
// opens the chat as a window beside the page on desktop, and as a
// full-screen modal on a phone. The chat itself is SopAsk in its 'dock'
// variant, so this file is only the shell around it.
//
// The chat outlives closing the window and changing pages. AdminLayout
// mounts this island with transition:persist, so the ClientRouter carries the
// same React tree (and the answer being streamed into it) from page to page;
// Close only hides the window. A hard reload drops the stream, but SopAsk
// restores the open conversation from localStorage and reattaches to a live
// answer, as the full page does.
//
// The chat is mounted the first time the window opens — nobody pays for the
// history fetch until they want it — and stays mounted after that. On
// /admin/ask the page is the chat, so the dock steps aside there: it hides,
// and once idle it lets its copy go, so coming back out mounts a fresh one
// that opens whatever conversation the full page left open.
//
// A page can also open the window itself, about something on it ("Chat about
// this" on a suggestion card, lib/pyre-agent/open-chat): the window opens
// beside the page and the chat inside starts a new conversation with that
// attached. The dock being mounted is what tells those buttons there is a
// chat to open.
//
// Voice chat does not end with the window: closed by hand, or stepping
// aside for a page on a phone, the conversation goes on behind it. The
// launcher turns into a lit microphone to say so, and over it stand two
// buttons, to mute the microphone and to end voice chat, so neither needs
// the window opened again. Between the window and the full page it is
// handed over (carryVoice).
//
// Neither covers what opens over the page. While a task's drawer or a dialog
// is up, the launcher and the window slide to the nearest clear space beside
// it, above its backdrop so that they can still be used, and slide home when
// it closes (useDockPlacement; the movement is in admin.css). A window with
// no room beside it tucks into the launcher meanwhile and comes back after;
// tapping the launcher then brings it out over the dialog.
//
// The launcher itself has two gestures. A tap opens the window on the
// conversation that was open (the chat restores it, and a new one only when
// there was none). Pressing and holding opens it on a new conversation
// instead, asked for the same way a page asks (openNewAgentChat); the one
// that was open stays in the history.

import {
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  carryVoice,
  onChatOpen,
  openNewAgentChat,
  peekCarriedVoice,
  registerChatHost,
} from '@/lib/pyre-agent/open-chat';
import {
  CloseIcon,
  ExpandIcon,
  FlameIcon,
  MicIcon,
  MicOffIcon,
  StopIcon,
  WorkingSpinner,
} from './ChatIcons';
import { SopAsk, type VoiceControls } from './SopAsk';
import { useDockPlacement } from './useDockPlacement';
import { useSheetSwipe } from './useSheetSwipe';

/** Whether the window was open, so a reload of the same tab keeps it open. */
const OPEN_KEY = 'pyre-agent:dock-open';
/** Whether an answer finished out of sight and has not been looked at since. */
const UNREAD_KEY = 'pyre-agent:dock-unread';
const ASK_PATH = '/admin/ask';
/** Below Tailwind's md breakpoint the window is a full-screen modal. */
const PHONE_QUERY = '(max-width: 47.99rem)';

function readOpen(): boolean {
  try {
    return window.sessionStorage.getItem(OPEN_KEY) === '1';
  } catch {
    return false;
  }
}

function writeOpen(open: boolean): void {
  try {
    if (open) window.sessionStorage.setItem(OPEN_KEY, '1');
    else window.sessionStorage.removeItem(OPEN_KEY);
  } catch {
    // Storage unavailable: the window just starts closed after a reload.
  }
}

function readUnread(): boolean {
  try {
    return window.sessionStorage.getItem(UNREAD_KEY) === '1';
  } catch {
    return false;
  }
}

function writeUnread(unread: boolean): void {
  try {
    if (unread) window.sessionStorage.setItem(UNREAD_KEY, '1');
    else window.sessionStorage.removeItem(UNREAD_KEY);
  } catch {
    // Storage unavailable: the flame just forgets over a reload.
  }
}

function isPhone(): boolean {
  return window.matchMedia(PHONE_QUERY).matches;
}

/** Opening and closing only animate for someone who has not asked for less motion. */
function motionAllowed(): boolean {
  return window.matchMedia('(prefers-reduced-motion: no-preference)').matches;
}

/** Longer than either animation: lets go of one whose end event never came. */
const ANIMATION_FALLBACK_MS = 500;

/** Holding the launcher this long opens a new chat instead of the open one. */
export const HOLD_FOR_NEW_CHAT_MS = 500;

/** The space between the launcher and the voice buttons over it. */
const VOICE_CONTROLS_GAP = 8;

const voiceControlClass =
  'flex h-10 w-10 items-center justify-center rounded-full border bg-[var(--pyre-black)] shadow-lg shadow-black/40 transition-colors';

const headerButtonClass =
  'rounded border border-white/10 bg-white/5 p-1.5 text-white/70 transition-colors hover:border-white/30 hover:text-white';

/**
 * On a phone the window is a sheet, and pulling its top bar down takes it
 * away (useSheetSwipe; SopAsk marks the bar). A child of the window so that
 * it mounts with it: the hook finds its panel once, on mount.
 */
function PullToClose({
  panelRef,
  enabled,
  onClosed,
}: {
  panelRef: RefObject<HTMLDivElement | null>;
  enabled: boolean;
  onClosed: () => void;
}) {
  useSheetSwipe(panelRef, {
    enabled,
    requestClose: async () => true,
    onClosed,
    sidePanelQuery: '(min-width: 48rem)',
    canStart: (target) => target instanceof Element && !!target.closest('[data-chat-toolbar]'),
  });
  return null;
}

interface Props {
  isAdmin?: boolean;
  hasBoards?: boolean;
}

export function PyreAgentDock({ isAdmin = false, hasBoards = false }: Props) {
  const [open, setOpenState] = useState(false);
  const [mounted, setMounted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [onAskPage, setOnAskPage] = useState(false);
  const [voice, setVoice] = useState({ on: false, muted: false });
  const voiceRef = useRef(voice);
  const busyRef = useRef(false);
  busyRef.current = busy;
  /** The chat's own mute and hang-up, for the buttons over the launcher. */
  const voiceControls = useRef<VoiceControls | null>(null);
  const onVoiceChange = useCallback((next: { on: boolean; muted: boolean }) => {
    voiceRef.current = next;
    setVoice(next);
  }, []);
  // The launcher says what the chat is doing behind it: a grey flame when
  // nothing is, the blue working knot while an answer is being written, and a
  // gold flame once one has finished that nobody has looked at yet.
  const [unread, setUnread] = useState(false);
  // Which way the window is moving, while it is. Set only when someone opens
  // or closes it by hand: a reload that restores it, and a navigation that
  // hides it, change it at once. The styles are in admin.css; the attribute
  // comes off when the animation ends, because the router re-inserts this
  // island on every navigation and a standing animation would replay.
  const [anim, setAnim] = useState<'in' | 'out' | null>(null);
  const openRef = useRef(false);
  openRef.current = open;
  const panelRef = useRef<HTMLDivElement>(null);
  const launcherRef = useRef<HTMLButtonElement>(null);
  const placement = useDockPlacement(panelRef, PHONE_QUERY);
  const placementRef = useRef(placement);
  placementRef.current = placement;
  /** Brought out by hand over a dialog that leaves it no room: it stays until that closes. */
  const [over, setOver] = useState(false);
  /** Open, but put away for a dialog that leaves it no room. */
  const [tucked, setTucked] = useState(false);
  const tuckedRef = useRef(false);
  tuckedRef.current = tucked;
  /** The window is coming back on its own, so it does not take the focus. */
  const returning = useRef(false);
  // The press on the launcher, while it is down: the timer that makes it a
  // hold, and whether it already was one — the click that follows letting go
  // (and the phone's long-press menu) is then not a tap.
  const hold = useRef<{ timer: number | null; held: boolean }>({ timer: null, held: false });
  const endHold = useCallback(() => {
    if (hold.current.timer !== null) window.clearTimeout(hold.current.timer);
    hold.current.timer = null;
  }, []);
  useEffect(() => endHold, [endHold]);

  const setOpen = useCallback((next: boolean) => {
    const showing = openRef.current && !tuckedRef.current;
    if (next !== showing && motionAllowed()) setAnim(next ? 'in' : 'out');
    setOpenState(next);
    setOver(next && placementRef.current.modal);
    setTucked(false);
    if (next) setMounted(true);
    writeOpen(next);
  }, []);

  useEffect(() => {
    if (!placement.modal) setOver(false);
  }, [placement.modal]);
  // Before paint, so the window is never seen on top of the dialog.
  const noRoom = open && !over && placement.window === 'none';
  useLayoutEffect(() => {
    if (noRoom === tuckedRef.current) return;
    setTucked(noRoom);
    if (!openRef.current) return;
    returning.current = !noRoom;
    if (motionAllowed()) setAnim(noRoom ? 'out' : 'in');
  }, [noRoom]);

  // First paint: reopen if this tab had the window open, and note the page.
  useEffect(() => {
    setOnAskPage(window.location.pathname === ASK_PATH);
    setUnread(readUnread());
    if (readOpen() && window.location.pathname !== ASK_PATH) {
      setOpenState(true);
      setMounted(true);
    }
  }, []);

  // Tell the pages there is a chat here, and open when one asks. On the full
  // page the chat there takes it instead.
  useEffect(() => registerChatHost(), []);
  useEffect(
    () =>
      onChatOpen(() => {
        if (window.location.pathname !== ASK_PATH) setOpen(true);
      }),
    [setOpen]
  );

  // Each ClientRouter navigation. `document` outlives the swap, so this
  // listener is registered once for the life of the island. On a phone the
  // modal covers the page, so following a link out of an answer closes it to
  // show where the link went; on desktop the window stays beside the page.
  useEffect(() => {
    const onSwap = () => {
      const askPage = window.location.pathname === ASK_PATH;
      setOnAskPage(askPage);
      if (askPage || isPhone()) {
        setAnim(null);
        setOpenState(false);
        writeOpen(false);
      }
      if (askPage) {
        const { on, muted } = voiceRef.current;
        if (on) carryVoice({ muted, answering: busyRef.current });
      } else if (peekCarriedVoice()) {
        // Mounted for a chat coming from the full page, which has none here yet.
        setMounted(true);
      }
    };
    document.addEventListener('astro:after-swap', onSwap);
    return () => document.removeEventListener('astro:after-swap', onSwap);
  }, []);

  // On the full page, let go of the docked chat once nothing is streaming
  // into it; leaving the page mounts a fresh one from what the page left.
  useEffect(() => {
    if (onAskPage && !busy) setMounted(false);
  }, [onAskPage, busy]);

  useEffect(() => {
    if (!anim) return;
    const timer = window.setTimeout(() => setAnim(null), ANIMATION_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [anim]);

  const visible = open && !onAskPage && !tucked;

  // The launcher comes and goes with the window, so a press does not outlive
  // either: a hold that opened the window must not swallow the next tap.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the window opens or closes
  useEffect(() => {
    endHold();
    hold.current.held = false;
  }, [visible, endHold]);

  // The phone modal covers the page, so the page under it must not scroll.
  // <html> rather than <body>: the router swaps <body> on every navigation.
  useEffect(() => {
    if (!visible || !isPhone()) return;
    const root = document.documentElement;
    const previous = root.style.overflow;
    root.style.overflow = 'hidden';
    return () => {
      root.style.overflow = previous;
    };
  }, [visible]);

  // An answer that finishes with the window closed is unread until the
  // window (or the full page, which shows the same conversation) is opened.
  const seen = visible || onAskPage;
  const wasBusy = useRef(false);
  useEffect(() => {
    if (seen) {
      setUnread(false);
      writeUnread(false);
    } else if (wasBusy.current && !busy) {
      setUnread(true);
      writeUnread(true);
    }
    wasBusy.current = busy;
  }, [busy, seen]);

  // A pull that closed the window leaves its exit animation holding the
  // panel off screen; let go of it once the window is hidden. The Close
  // button's own animation is CSS and is not touched.
  useEffect(() => {
    if (visible) return;
    for (const animation of panelRef.current?.getAnimations?.() ?? []) {
      if (!(animation instanceof CSSAnimation)) animation.cancel();
    }
  }, [visible]);

  // Opening puts the cursor in the composer on desktop (a phone would pop the
  // keyboard over the examples); closing hands focus back to the launcher.
  const wasVisible = useRef(false);
  useEffect(() => {
    if (visible && !wasVisible.current && !isPhone() && !returning.current) {
      requestAnimationFrame(() => {
        panelRef.current?.querySelector<HTMLTextAreaElement>('textarea')?.focus();
      });
    } else if (!visible && wasVisible.current) {
      const active = document.activeElement;
      if (!active || active === document.body || panelRef.current?.contains(active)) {
        launcherRef.current?.focus({ preventScroll: true });
      }
    }
    if (visible) returning.current = false;
    wasVisible.current = visible;
  }, [visible]);

  // Escape here is not for the dialog behind: its listener is on the document.
  const keepEscape = (event: ReactKeyboardEvent) => {
    if (event.key !== 'Escape' || !placement.modal) return;
    if (!panelRef.current?.querySelector('[aria-modal="true"]')) event.stopPropagation();
  };
  const windowPlace = typeof placement.window === 'object' ? placement.window : null;

  if (onAskPage && !mounted) return null;
  const launcherShown = !visible && !onAskPage;

  return (
    <>
      {launcherShown && voice.on && (
        // biome-ignore lint/a11y/useSemanticElements: a fieldset brings a border and a legend to undo
        <div
          role="group"
          aria-label="Voice chat"
          data-testid="launcher-voice-controls"
          data-lifted={placement.modal || undefined}
          style={
            placement.launcher
              ? {
                  right: placement.launcher.right,
                  bottom: placement.launcher.bottom + placement.launcher.size + VOICE_CONTROLS_GAP,
                  width: placement.launcher.size,
                }
              : undefined
          }
          onKeyDown={keepEscape}
          className="pyre-agent-voice-controls fixed right-4 z-30 flex w-12 flex-col items-center gap-2"
        >
          <button
            type="button"
            aria-label="Mute microphone"
            aria-pressed={voice.muted}
            title={voice.muted ? 'Microphone muted. Press to unmute.' : 'Mute the microphone'}
            className={`${voiceControlClass} ${
              voice.muted
                ? 'border-[var(--pyre-red)]/60 text-[var(--pyre-red)] hover:border-[var(--pyre-red)]'
                : 'border-sky-400/50 text-sky-300 hover:border-sky-400'
            }`}
            onClick={() => voiceControls.current?.setMuted(!voice.muted)}
          >
            {voice.muted ? <MicOffIcon className="h-5 w-5" /> : <MicIcon className="h-5 w-5" />}
          </button>
          <button
            type="button"
            aria-label="End voice chat"
            title="End voice chat"
            className={`${voiceControlClass} border-white/15 text-white/70 hover:border-[var(--pyre-red)]/60 hover:text-[var(--pyre-red)]`}
            onClick={() => {
              voiceControls.current?.stop();
              // These buttons go with voice chat; the launcher stays.
              launcherRef.current?.focus({ preventScroll: true });
            }}
          >
            <StopIcon className="h-5 w-5" />
          </button>
        </div>
      )}

      {launcherShown && (
        <button
          ref={launcherRef}
          type="button"
          data-lifted={placement.modal || undefined}
          style={
            placement.launcher
              ? {
                  right: placement.launcher.right,
                  bottom: placement.launcher.bottom,
                  width: placement.launcher.size,
                  height: placement.launcher.size,
                }
              : undefined
          }
          onKeyDown={keepEscape}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            endHold();
            hold.current.held = false;
            hold.current.timer = window.setTimeout(() => {
              hold.current = { timer: null, held: true };
              // The listener above opens the window; the chat starts the new conversation.
              openNewAgentChat();
            }, HOLD_FOR_NEW_CHAT_MS);
          }}
          onPointerUp={endHold}
          onPointerLeave={endHold}
          onPointerCancel={endHold}
          onContextMenu={(event) => {
            // A long press on a phone asks for the context menu as well.
            if (hold.current.timer !== null || hold.current.held) event.preventDefault();
          }}
          onClick={() => {
            if (hold.current.held) {
              hold.current.held = false;
              return;
            }
            setOpen(true);
          }}
          aria-haspopup="dialog"
          aria-expanded={false}
          aria-controls="pyre-agent-dock"
          data-anim={anim === 'out' ? 'in' : undefined}
          aria-label={
            voice.on
              ? `Pyre Agent (voice chat ${voice.muted ? 'muted' : 'on'})`
              : busy
                ? 'Pyre Agent (writing an answer)'
                : unread
                  ? 'Pyre Agent (new answer)'
                  : 'Pyre Agent'
          }
          title="Pyre Agent (hold for a new chat)"
          className={`pyre-agent-launcher fixed right-4 z-30 flex h-12 w-12 items-center justify-center rounded-full border bg-[var(--pyre-black)] shadow-lg shadow-black/40 ${
            voice.on || busy
              ? 'border-sky-400/50 text-sky-400 hover:border-sky-400'
              : unread
                ? 'border-[var(--pyre-gold)]/60 text-[var(--pyre-gold)] hover:border-[var(--pyre-gold)] hover:bg-[var(--pyre-gold)]/10'
                : 'border-white/15 text-white/45 hover:border-white/30 hover:text-white/70'
          }`}
        >
          <span className={busy && voice.on ? 'pyre-agent-thinking flex' : 'flex'}>
            {voice.on ? (
              voice.muted ? (
                <MicOffIcon />
              ) : (
                <MicIcon />
              )
            ) : busy ? (
              <WorkingSpinner className="h-7 w-7" />
            ) : (
              <FlameIcon />
            )}
          </span>
        </button>
      )}

      {mounted && (
        <div
          id="pyre-agent-dock"
          ref={panelRef}
          role="dialog"
          aria-label="Pyre Agent"
          aria-hidden={!visible}
          inert={!visible}
          data-anim={anim ?? undefined}
          data-lifted={placement.modal || undefined}
          style={windowPlace ?? undefined}
          onKeyDown={keepEscape}
          onAnimationEnd={(event) => {
            if (event.target === event.currentTarget) setAnim(null);
          }}
          className={`pyre-agent-window fixed inset-0 z-[45] flex-col bg-[var(--pyre-black)] pb-[env(safe-area-inset-bottom)] md:inset-auto md:right-4 md:z-30 md:h-[min(680px,calc(100dvh-6rem))] md:w-[420px] md:overflow-hidden md:rounded-lg md:border md:border-white/15 md:pb-0 md:shadow-2xl md:shadow-black/50 ${
            visible || (anim === 'out' && !onAskPage) ? 'flex' : 'hidden'
          }`}
        >
          <PullToClose
            panelRef={panelRef}
            enabled={visible}
            onClosed={() => {
              setAnim(null);
              setOpenState(false);
              writeOpen(false);
            }}
          />
          <div className="flex min-h-0 flex-1 flex-col">
            <SopAsk
              variant="dock"
              active={!onAskPage}
              voiceControls={voiceControls}
              isAdmin={isAdmin}
              hasBoards={hasBoards}
              onBusyChange={setBusy}
              onVoiceChange={onVoiceChange}
              toolbarEnd={
                <>
                  <a
                    href={ASK_PATH}
                    data-astro-prefetch
                    aria-label="Full page"
                    title="Full page"
                    className={headerButtonClass}
                  >
                    <ExpandIcon />
                  </a>
                  <button
                    type="button"
                    aria-label="Close"
                    title="Close"
                    className={headerButtonClass}
                    onClick={() => setOpen(false)}
                  >
                    <CloseIcon />
                  </button>
                </>
              }
            />
          </div>
        </div>
      )}
    </>
  );
}
