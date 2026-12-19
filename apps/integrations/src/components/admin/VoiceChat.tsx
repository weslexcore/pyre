// Voice chat's pieces in the Pyre Agent composer (SopAsk): the microphone
// button beside Send that turns it on and off, and the strip above the
// composer that says what it is doing while it is on — listening, hearing
// you, writing it down, waiting for the answer, saying it — with the choice
// between answers said aloud and answers as text only. The microphone itself
// is useVoiceChat.

import type { RefObject } from 'react';
import { MicIcon, SpeakerIcon, SpeakerOffIcon, StopIcon } from './ChatIcons';
import type { VoiceStatus } from './useVoiceChat';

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

const STATUS_TEXT: Record<Exclude<VoiceStatus, 'off'>, string> = {
  starting: 'Starting the microphone…',
  listening: 'Listening. Just talk; it sends when you pause.',
  hearing: 'Hearing you…',
  transcribing: 'Writing that down…',
  waiting: 'Pyre Agent is answering…',
  speaking: 'Pyre Agent is talking…',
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
      title={on ? 'End voice chat' : 'Voice chat: talk, and it sends when you pause'}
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

/** What voice chat is doing, above the composer while it is on. */
export function VoiceBar({
  status,
  spoken,
  meterRef,
  onSpokenChange,
  onStopSpeaking,
}: {
  status: VoiceStatus;
  spoken: boolean;
  meterRef: RefObject<HTMLSpanElement | null>;
  onSpokenChange: (spoken: boolean) => void;
  onStopSpeaking: () => void;
}) {
  if (status === 'off') return null;
  const live = status === 'listening' || status === 'hearing';
  return (
    <div
      data-testid="voice-bar"
      data-voice-status={status}
      className="mb-2 flex items-center gap-2 rounded border border-sky-400/30 bg-sky-400/10 px-2.5 py-1.5"
    >
      {/* The microphone's level: the bar fills as it hears more. */}
      <span
        ref={meterRef}
        aria-hidden="true"
        className={`voice-meter h-3 w-1.5 shrink-0 overflow-hidden rounded-full bg-white/15 ${
          live ? '' : 'opacity-30'
        }`}
      >
        <span className="voice-meter-fill block h-full w-full rounded-full bg-sky-300" />
      </span>
      <p role="status" className="min-w-0 flex-1 truncate text-xs text-sky-100/90">
        {STATUS_TEXT[status]}
      </p>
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
