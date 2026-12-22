// Voice chat's pieces in the Pyre Agent composer (SopAsk): the microphone
// button beside Send that turns it on, and the panel that takes the
// composer's place while it is on (VoicePanel). The panel shows rather than
// tells: the large microphone button is the state of the microphone (lit
// while it hears you, crossed out when muted), and over it are the words as
// they are said, a loudspeaker while the assistant talks, or words for a step
// of its work worth naming ("Searching the web"). A screen reader is told the
// state in words.
// Also here: the recording a spoken question was written down from, on that
// question, to play back, and the buttons under an answer. The microphone
// itself is useVoiceChat.

import { type ReactNode, useEffect, useRef, useState } from 'react';
import { clampSpeechSpeed, SPEECH_SPEEDS } from '@/lib/voice/limits';
import {
  CheckIcon,
  CloseIcon,
  CopyIcon,
  MicIcon,
  MicOffIcon,
  PlayIcon,
  SpeakerIcon,
  SpeakerOffIcon,
  StopIcon,
  WorkingSpinner,
} from './ChatIcons';
import { PUSH_HOLD_MS, type VoiceStatus } from './useVoiceChat';

/** A spoken question's recording, as the chat keeps it for this visit. */
export interface HeardAudio {
  /** An object URL for the WAV that was sent. */
  url: string;
  seconds: number;
}

/**
 * Under a question that was spoken: that it was, how long the recording is,
 * and a button to hear what the assistant was sent. Kept for this visit only;
 * the recording is not stored.
 */
export function HeardClipPlayer({ clip }: { clip: HeardAudio }) {
  const [playing, setPlaying] = useState(false);
  const audio = useRef<HTMLAudioElement | null>(null);
  useEffect(() => () => audio.current?.pause(), []);
  const toggle = () => {
    if (playing) {
      audio.current?.pause();
      setPlaying(false);
      return;
    }
    const player = audio.current ?? new Audio(clip.url);
    audio.current = player;
    player.currentTime = 0;
    player.onended = () => setPlaying(false);
    setPlaying(true);
    player.play().catch(() => setPlaying(false));
  };
  const seconds = Math.max(1, Math.round(clip.seconds));
  return (
    <button
      type="button"
      data-testid="heard-clip"
      aria-label={playing ? 'Stop the recording' : 'Play what was heard'}
      title={
        playing
          ? 'Stop the recording'
          : 'Spoken. Play the recording Pyre Agent was sent (kept until you leave the page).'
      }
      className="mt-1 flex items-center gap-1.5 rounded-full border border-white/10 px-2 py-0.5 font-mono text-[10px] text-white/50 transition-colors hover:border-white/30 hover:text-white"
      onClick={toggle}
    >
      {playing ? <StopIcon className="h-3 w-3" /> : <MicIcon className="h-3 w-3" />}
      <span>
        {playing ? 'Playing' : 'Heard'} · {seconds}s
      </span>
    </button>
  );
}

/** Whether answers are said aloud, kept for next time. Voice on is never kept: the microphone starts off. */
const SPOKEN_KEY = 'pyre-agent:voice-replies';

export function readSpokenReplies(): boolean {
  try {
    return window.localStorage.getItem(SPOKEN_KEY) !== '0';
  } catch {
    return true;
  }
}

export function writeSpokenReplies(spoken: boolean): void {
  try {
    if (spoken) window.localStorage.removeItem(SPOKEN_KEY);
    else window.localStorage.setItem(SPOKEN_KEY, '0');
  } catch {
    // Not remembered, then.
  }
}

/** How fast answers are said, kept for next time. */
const SPEED_KEY = 'pyre-agent:voice-speed';

export function readSpeechSpeed(): number {
  try {
    const stored = window.localStorage.getItem(SPEED_KEY);
    return stored ? clampSpeechSpeed(Number(stored)) : 1;
  } catch {
    return 1;
  }
}

export function writeSpeechSpeed(speed: number): void {
  try {
    if (speed === 1) window.localStorage.removeItem(SPEED_KEY);
    else window.localStorage.setItem(SPEED_KEY, String(speed));
  } catch {
    // Not remembered, then.
  }
}

/** The speed after this one, round the choices. */
export function nextSpeechSpeed(speed: number): number {
  const at = SPEECH_SPEEDS.indexOf(speed as (typeof SPEECH_SPEEDS)[number]);
  return SPEECH_SPEEDS[(at + 1) % SPEECH_SPEEDS.length] as number;
}

/** How fast answers are said: the pace as a number, and a press moves to the next. */
export function SpeedButton({
  speed,
  onChange,
}: {
  speed: number;
  onChange: (speed: number) => void;
}) {
  return (
    <button
      type="button"
      aria-label={`Speech speed: ${speed} times`}
      title="How fast answers are said. Press to change; it applies from the next sentence."
      className="shrink-0 rounded border border-white/10 px-1 py-0.5 font-mono text-[10px] tabular-nums text-white/60 transition-colors hover:border-white/30 hover:text-white"
      onClick={() => onChange(nextSpeechSpeed(speed))}
    >
      {speed}×
    </button>
  );
}

const replyIconClass = 'rounded p-1 text-white/40 transition-colors hover:text-[var(--pyre-gold)]';

/**
 * Under an answer: read it aloud (and stop), with the speed beside it while
 * it is being read, and copy it — as the markdown it was written in, so it
 * pastes into a document with its lists and links.
 */
export function ReplyActions({
  markdown,
  reading,
  speed,
  onRead,
  onStop,
  onSpeedChange,
}: {
  markdown: string;
  /** This answer is the one being said. */
  reading: boolean;
  speed: number;
  onRead: () => void;
  onStop: () => void;
  onSpeedChange: (speed: number) => void;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(markdown);
      setCopied(true);
    } catch {
      // No clipboard access (an insecure page, a refusal): nothing to say.
    }
  };
  return (
    <div data-testid="reply-actions" className="mt-1.5 flex items-center gap-1">
      <button
        type="button"
        aria-label={reading ? 'Stop reading' : 'Read aloud'}
        title={reading ? 'Stop reading' : 'Read this answer aloud'}
        className={`${replyIconClass} ${reading ? 'text-[var(--pyre-gold)]' : ''}`}
        onClick={reading ? onStop : onRead}
      >
        {reading ? <StopIcon className="h-3.5 w-3.5" /> : <PlayIcon className="h-3.5 w-3.5" />}
      </button>
      {reading && <SpeedButton speed={speed} onChange={onSpeedChange} />}
      <button
        type="button"
        aria-label={copied ? 'Copied' : 'Copy as markdown'}
        title={copied ? 'Copied' : 'Copy this answer as markdown'}
        className={replyIconClass}
        onClick={() => void copy()}
      >
        {copied ? <CheckIcon className="h-3.5 w-3.5" /> : <CopyIcon className="h-3.5 w-3.5" />}
      </button>
    </div>
  );
}

/** The state in words, for a screen reader; sighted people get the icon and the drawing. */
const STATUS_NAME: Record<Exclude<VoiceStatus, 'off'>, string> = {
  starting: 'Starting the microphone',
  muted: 'Microphone muted',
  listening: 'Listening',
  hearing: 'Hearing you',
  transcribing: 'Writing that down',
  waiting: 'Working',
  speaking: 'Reading the answer aloud',
};

/** The microphone beside Send: voice chat on and off. */
export function VoiceButton({
  status,
  disabled,
  onToggle,
}: {
  status: VoiceStatus;
  disabled?: boolean;
  onToggle: () => void;
}) {
  const on = status !== 'off';
  return (
    <button
      type="button"
      aria-label="Voice chat"
      aria-pressed={on}
      title={on ? 'End voice chat' : 'Voice chat'}
      className={`shrink-0 rounded-lg border p-1.5 transition-colors disabled:opacity-40 ${
        on
          ? 'border-sky-400/60 bg-sky-400/15 text-sky-300 hover:border-sky-400'
          : 'border-transparent text-white/50 hover:text-white'
      }`}
      disabled={disabled}
      onClick={onToggle}
    >
      <MicIcon />
    </button>
  );
}

const barButtonClass =
  'shrink-0 rounded border border-white/10 p-1 text-white/60 transition-colors hover:border-white/30 hover:text-white';
const cornerButtonClass =
  'shrink-0 rounded-lg border border-white/10 p-1.5 transition-colors hover:border-white/30 hover:text-white';

/** The turn being written down (dots), or an answer being said (a loudspeaker). */
function StateIcon({ status }: { status: 'transcribing' | 'speaking' }) {
  const frame = 'flex h-6 w-6 shrink-0 items-center justify-center rounded-full';
  if (status === 'speaking') {
    return (
      <span className={`${frame} bg-[var(--pyre-gold)]/15 text-[var(--pyre-gold)]`}>
        <span className="flex motion-safe:animate-pulse">
          <SpeakerIcon className="h-3.5 w-3.5" />
        </span>
      </span>
    );
  }
  return (
    <span className={`${frame} gap-0.5 text-sky-300`}>
      {[0, 1, 2].map((n) => (
        <span
          key={n}
          className="h-1 w-1 rounded-full bg-current motion-safe:animate-bounce"
          style={{ animationDelay: `${n * 120}ms` }}
        />
      ))}
    </span>
  );
}

/** How long the composer takes to turn into the voice panel, and back. */
export const MODE_SWITCH_MS = 300;

/** True while `on`, and for the length of the switch after: what is leaving stays to be seen leaving. */
export function useLinger(on: boolean, ms = MODE_SWITCH_MS): boolean {
  const [lingering, setLingering] = useState(on);
  useEffect(() => {
    if (on) {
      setLingering(true);
      return;
    }
    const timer = window.setTimeout(() => setLingering(false), ms);
    return () => window.clearTimeout(timer);
  }, [on, ms]);
  return on || lingering;
}

/**
 * Voice chat, in the composer's place while it is on: the text box folds
 * away and this opens where it was (and the other way round on leaving).
 * The microphone is the large button in the middle: a tap mutes and
 * unmutes, and held down (or Space held on it) it is push to talk — what is
 * said until it is let go is one turn, whatever the pauses, sent on letting
 * go, muted or not. Adding files and the choice of model sit bottom left;
 * bottom right, whether answers are said aloud, and the way out. Above the
 * microphone: what it hears, as a drawing and then as words while they are
 * said, or what the assistant is doing while it works.
 */
export function VoicePanel({
  status,
  activity,
  heard,
  notice,
  spoken,
  muted,
  pushing = false,
  attach,
  onSpokenChange,
  onMutedChange,
  onPushToTalk,
  onStopSpeaking,
  onStopAnswer,
  onExit,
}: {
  status: VoiceStatus;
  /** What the assistant is doing while it works ("Searching the web"), when known. */
  activity?: string | null;
  /** The words of the turn being said, as far as they have been made out. */
  heard: string;
  /** Why the last turn came to nothing, for a few seconds; empty otherwise. */
  notice: string;
  spoken: boolean;
  muted: boolean;
  /** The microphone is held down: push to talk. */
  pushing?: boolean;
  /** The composer's own buttons: adding files, and the choice of model. */
  attach: ReactNode;
  onSpokenChange: (spoken: boolean) => void;
  onMutedChange: (muted: boolean) => void;
  /** Push to talk: down, then up (sent) or up with `cancel` (a tap, dropped). */
  onPushToTalk?: (down: boolean, cancel?: boolean) => void;
  onStopSpeaking: () => void;
  /** Stop the answer being written, when it can be stopped. */
  onStopAnswer?: (() => void) | null;
  onExit: () => void;
}) {
  const on = status !== 'off';
  const mounted = useLinger(on);
  // While it folds away it keeps the look it had.
  const last = useRef<Exclude<VoiceStatus, 'off'>>('listening');
  if (status !== 'off') last.current = status;
  const shown = last.current;
  const microphone = useRef<HTMLButtonElement | null>(null);
  /** When the microphone went down, while it is down; and that the click after a hold is not a tap. */
  const pressedAt = useRef<number | null>(null);
  const skipClick = useRef(false);
  const pressDown = () => {
    if (pressedAt.current !== null || !onPushToTalk) return;
    pressedAt.current = Date.now();
    skipClick.current = false;
    onPushToTalk(true);
  };
  /** Let go: a hold is sent (or dropped, `lost`), and the click that follows ignored; a tap is left to the click. */
  const pressUp = (lost = false) => {
    if (pressedAt.current === null || !onPushToTalk) return;
    const held = Date.now() - pressedAt.current >= PUSH_HOLD_MS;
    pressedAt.current = null;
    onPushToTalk(false, !held || lost);
    if (!held) return;
    // The click that ends a hold is not a tap; one that never comes is not waited for.
    skipClick.current = true;
    window.setTimeout(() => {
      skipClick.current = false;
    }, 500);
  };
  useEffect(() => {
    // Folding away with the button held: let go for them.
    if (!on && pressedAt.current !== null) {
      pressedAt.current = null;
      onPushToTalk?.(false, true);
    }
  }, [on, onPushToTalk]);
  useEffect(() => {
    // The button that was pressed to get here has folded away with the text box.
    if (on) microphone.current?.focus({ preventScroll: true });
  }, [on]);
  if (!mounted) return null;
  const working = shown === 'waiting' && activity && activity !== 'Thinking' ? activity : null;
  const hearing = shown === 'hearing';
  return (
    <div
      data-testid="voice-bar"
      data-voice-status={status}
      inert={!on}
      className={`grid transition-[grid-template-rows,opacity] duration-300 ease-out motion-reduce:transition-none ${
        on
          ? 'grid-rows-[1fr] opacity-100 starting:grid-rows-[0fr] starting:opacity-0'
          : 'grid-rows-[0fr] opacity-0'
      }`}
    >
      <div className="min-h-0 overflow-hidden">
        <div className="relative flex flex-col items-center gap-3 rounded-xl border border-sky-400/30 bg-sky-400/10 px-3 pb-3 pt-2.5">
          <span role="status" className="sr-only">
            {on ? notice || (working ?? STATUS_NAME[shown]) : ''}
          </span>
          {/* Over the microphone: the words as they are said; or that they could
              not be made out; or what the assistant is doing, and a way to
              stop it. Long turns keep their latest words in view. A screen
              reader gets the message itself once it is sent. */}
          <div className="flex min-h-7 w-full items-center justify-center gap-2">
            {heard ? (
              <div
                aria-hidden="true"
                className="flex max-h-20 w-full flex-col justify-end overflow-hidden text-center"
              >
                <p
                  data-testid="voice-heard"
                  className={`text-sm leading-5 text-[var(--pyre-creme)] ${
                    shown === 'transcribing' ? 'motion-safe:animate-pulse' : ''
                  }`}
                >
                  {heard.split(/\s+/).map((word, i) => (
                    // A word keeps its element while it stays the same, so only new ones fade in.
                    // biome-ignore lint/suspicious/noArrayIndexKey: words are positional
                    <span key={`${i}:${word}`} className="ask-stream-word">
                      {word}{' '}
                    </span>
                  ))}
                </p>
              </div>
            ) : notice ? (
              <p
                aria-hidden="true"
                data-testid="voice-notice"
                className="ask-stream-word text-center text-sm leading-5 text-[var(--pyre-gold)]"
              >
                {notice}
              </p>
            ) : (
              // Listening, hearing and muted are the large button's to show.
              (shown === 'transcribing' || shown === 'waiting' || shown === 'speaking') && (
                <>
                  {shown === 'waiting' ? (
                    <WorkingSpinner className="h-5 w-5 shrink-0 text-sky-400" />
                  ) : (
                    <StateIcon status={shown} />
                  )}
                  {working && (
                    <p aria-hidden="true" className="min-w-0 truncate text-xs text-sky-100/90">
                      {working}…
                    </p>
                  )}
                  {shown === 'speaking' && (
                    <button
                      type="button"
                      aria-label="Stop talking"
                      title="Stop talking: the answer stays on screen"
                      className={barButtonClass}
                      onClick={onStopSpeaking}
                    >
                      <StopIcon className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {shown === 'waiting' && onStopAnswer && (
                    <button
                      type="button"
                      aria-label="Stop"
                      title="Stop this answer"
                      className={barButtonClass}
                      onClick={onStopAnswer}
                    >
                      <StopIcon className="h-3.5 w-3.5" />
                    </button>
                  )}
                </>
              )
            )}
          </div>
          <span className="relative flex">
            {(hearing || pushing) && (
              <span
                aria-hidden="true"
                className="absolute inset-0 rounded-full bg-sky-400/40 motion-safe:animate-ping"
              />
            )}
            <button
              ref={microphone}
              type="button"
              aria-label="Mute microphone"
              aria-pressed={muted}
              aria-description={onPushToTalk ? 'Hold to talk' : undefined}
              data-pushing={pushing || undefined}
              title={
                pushing
                  ? 'Talking. Let go to send.'
                  : muted
                    ? 'Microphone muted. Press to unmute, or hold to talk.'
                    : 'Mute the microphone, or hold to talk.'
              }
              className={`relative flex h-16 w-16 touch-none select-none items-center justify-center rounded-full border-2 transition-[transform,background-color,border-color,color] duration-300 ease-out [-webkit-touch-callout:none] hover:scale-105 active:scale-95 motion-reduce:transition-none ${
                on ? 'scale-100 starting:scale-50' : 'scale-50'
              } ${
                pushing
                  ? 'scale-110 border-sky-300 bg-sky-400 text-[var(--pyre-black)]'
                  : muted
                    ? 'border-[var(--pyre-red)]/60 bg-[var(--pyre-red)]/15 text-[var(--pyre-red)]'
                    : hearing
                      ? 'border-sky-300 bg-sky-400 text-[var(--pyre-black)]'
                      : 'border-sky-400/60 bg-sky-400/20 text-sky-200 hover:border-sky-300'
              }`}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                // Let go anywhere, it is still this button's.
                event.currentTarget.setPointerCapture?.(event.pointerId);
                pressDown();
              }}
              onPointerUp={() => pressUp()}
              onPointerCancel={() => pressUp(true)}
              onContextMenu={(event) => event.preventDefault()}
              onKeyDown={(event) => {
                if (event.key !== ' ' || event.repeat) return;
                pressDown();
              }}
              onKeyUp={(event) => {
                if (event.key === ' ') pressUp();
              }}
              onBlur={() => pressUp()}
              onClick={() => {
                if (skipClick.current) {
                  skipClick.current = false;
                  return;
                }
                onMutedChange(!muted);
              }}
            >
              {muted && !pushing ? (
                <MicOffIcon className="h-7 w-7" />
              ) : (
                <MicIcon className="h-7 w-7" />
              )}
            </button>
          </span>
          <div className="absolute bottom-2 left-2 flex items-center">{attach}</div>
          <div className="absolute bottom-2 right-2 flex items-center gap-1.5">
            <button
              type="button"
              aria-label="Spoken replies"
              aria-pressed={spoken}
              title={
                spoken
                  ? 'Answers are said aloud. Press for text only.'
                  : 'Answers are text only. Press to have them said aloud.'
              }
              className={`${cornerButtonClass} ${spoken ? 'text-sky-200' : 'text-white/45'}`}
              onClick={() => onSpokenChange(!spoken)}
            >
              {spoken ? <SpeakerIcon /> : <SpeakerOffIcon />}
            </button>
            <button
              type="button"
              aria-label="End voice chat"
              title="End voice chat and go back to typing"
              className={`${cornerButtonClass} text-white/60`}
              onClick={onExit}
            >
              <CloseIcon />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
