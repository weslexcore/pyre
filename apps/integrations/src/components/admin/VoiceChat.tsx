// Voice chat's pieces in the Pyre Agent composer (SopAsk): the microphone
// button beside Send that turns it on and off, and the strip above the
// composer that shows what it is doing while it is on. The strip shows
// rather than tells: an icon for the state (a microphone listening, lit while
// it hears you; dots while that is written down; the flame while the
// assistant works; a loudspeaker while it talks), the microphone's level
// drawn as it is heard, and words only for what the assistant is doing
// ("Searching the web"). A screen reader is told the state in words. Beside
// them: mute the microphone, stop the talking, and the choice between
// answers said aloud and answers as text only — and the recording a
// spoken question was written down from, on that question, to play back. The
// microphone itself is useVoiceChat.

import { type RefObject, useEffect, useRef, useState } from 'react';
import { clampSpeechSpeed, SPEECH_SPEEDS } from '@/lib/voice/limits';
import {
  CheckIcon,
  CopyIcon,
  FlameIcon,
  MicIcon,
  MicOffIcon,
  PlayIcon,
  SpeakerIcon,
  SpeakerOffIcon,
  StopIcon,
} from './ChatIcons';
import type { VoiceStatus } from './useVoiceChat';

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
  waiting: 'Pyre Agent is working',
  speaking: 'Pyre Agent is talking',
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

/** The state as a picture. */
function StateIcon({ status }: { status: Exclude<VoiceStatus, 'off'> }) {
  const frame = 'flex h-6 w-6 shrink-0 items-center justify-center rounded-full';
  switch (status) {
    case 'starting':
      return (
        <span className={`${frame} text-sky-300/60 motion-safe:animate-pulse`}>
          <MicIcon className="h-3.5 w-3.5" />
        </span>
      );
    case 'muted':
      return (
        <span className={`${frame} bg-[var(--pyre-red)]/15 text-[var(--pyre-red)]`}>
          <MicOffIcon className="h-3.5 w-3.5" />
        </span>
      );
    case 'listening':
      return (
        <span className={`${frame} text-sky-300`}>
          <MicIcon className="h-3.5 w-3.5" />
        </span>
      );
    case 'hearing':
      return (
        <span className={`${frame} relative bg-sky-400 text-[var(--pyre-black)]`}>
          <span className="absolute inset-0 rounded-full bg-sky-400/60 motion-safe:animate-ping" />
          <MicIcon className="relative h-3.5 w-3.5" />
        </span>
      );
    case 'transcribing':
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
    case 'waiting':
      return (
        <span className={`${frame} text-sky-400`}>
          <span className="pyre-agent-thinking flex">
            <FlameIcon className="h-4 w-4" />
          </span>
        </span>
      );
    case 'speaking':
      return (
        <span className={`${frame} bg-[var(--pyre-gold)]/15 text-[var(--pyre-gold)]`}>
          <span className="flex motion-safe:animate-pulse">
            <SpeakerIcon className="h-3.5 w-3.5" />
          </span>
        </span>
      );
  }
}

/** What voice chat is doing, above the composer while it is on. */
export function VoiceBar({
  status,
  activity,
  spoken,
  muted,
  speed,
  waveRef,
  onSpokenChange,
  onMutedChange,
  onSpeedChange,
  onStopSpeaking,
}: {
  status: VoiceStatus;
  /** What the assistant is doing while it works ("Searching the web"), when known. */
  activity?: string | null;
  spoken: boolean;
  muted: boolean;
  speed: number;
  waveRef: RefObject<HTMLCanvasElement | null>;
  onSpeedChange: (speed: number) => void;
  onSpokenChange: (spoken: boolean) => void;
  onMutedChange: (muted: boolean) => void;
  onStopSpeaking: () => void;
}) {
  if (status === 'off') return null;
  const working = status === 'waiting' && activity && activity !== 'Thinking' ? activity : null;
  return (
    <div
      data-testid="voice-bar"
      data-voice-status={status}
      className="mb-2 flex items-center gap-2 rounded border border-sky-400/30 bg-sky-400/10 px-2 py-1.5"
    >
      <StateIcon status={status} />
      <span role="status" className="sr-only">
        {working ?? STATUS_NAME[status]}
      </span>
      {/* What the microphone is hearing, the last couple of seconds of it. */}
      <span aria-hidden="true" className="flex min-w-0 flex-1">
        <canvas
          ref={waveRef}
          width={144}
          height={32}
          data-testid="voice-wave"
          className="h-4 w-full"
        />
      </span>
      {working && (
        <p aria-hidden="true" className="max-w-[60%] shrink-0 truncate text-xs text-sky-100/90">
          {working}…
        </p>
      )}
      {status === 'speaking' && (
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
      <button
        type="button"
        aria-label="Mute microphone"
        aria-pressed={muted}
        title={muted ? 'Microphone muted. Press to unmute.' : 'Mute the microphone'}
        className={`${barButtonClass} ${
          muted ? 'border-[var(--pyre-red)]/50 text-[var(--pyre-red)]' : ''
        }`}
        onClick={() => onMutedChange(!muted)}
      >
        {muted ? <MicOffIcon className="h-3.5 w-3.5" /> : <MicIcon className="h-3.5 w-3.5" />}
      </button>
      {spoken && <SpeedButton speed={speed} onChange={onSpeedChange} />}
      <button
        type="button"
        aria-label="Spoken replies"
        aria-pressed={spoken}
        title={
          spoken
            ? 'Answers are said aloud. Press for text only.'
            : 'Answers are text only. Press to have them said aloud.'
        }
        className={barButtonClass}
        onClick={() => onSpokenChange(!spoken)}
      >
        {spoken ? (
          <SpeakerIcon className="h-3.5 w-3.5" />
        ) : (
          <SpeakerOffIcon className="h-3.5 w-3.5" />
        )}
      </button>
    </div>
  );
}
