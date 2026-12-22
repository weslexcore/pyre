// A person's own Pyre Agent settings (/admin/ask/settings): approvals
// (./AgentApprovals: auto-approve, and what always asks), what it remembers
// about them (./AgentMemories), for admins the API keys it reads other
// services with (./AgentApiKeys, which apply to everyone), and the voice it
// speaks in: each can be tried before it is chosen, and the choice
// is used from the next thing said, in voice chat and when an answer is read
// aloud. Kept in this browser (./speechVoice).

import { useEffect, useRef, useState } from 'react';
import { ErrorBanner } from '@/components/admin/ErrorBanner';
import { readError } from '@/lib/client/api';
import {
  DEFAULT_SPEECH_VOICE,
  SPEECH_VOICE_CHOICES,
  SPEECH_VOICE_SAMPLE,
  SPEECH_VOICES,
  type SpeechVoice,
} from '@/lib/voice/voices';
import { AgentApiKeys } from './AgentApiKeys';
import { AgentApprovals } from './AgentApprovals';
import { AgentMemories } from './AgentMemories';
import { WorkingSpinner } from './ChatIcons';
import { useSpeechVoice } from './speechVoice';
import { buttonClass } from './ui';

const SPEAK_URL = '/api/admin/voice-speak';

/** The voice being tried out: fetched, then playing. */
interface Preview {
  voice: SpeechVoice;
  state: 'loading' | 'playing';
}

export function AgentSettings({ canManageKeys = false }: { canManageKeys?: boolean }) {
  const [voice, setVoice] = useSpeechVoice();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The sample in the air, and how to take it back. */
  const playing = useRef<{ audio: HTMLAudioElement | null; url: string | null } | null>(null);
  /** Counts previews, so one that was stopped while loading does not start late. */
  const run = useRef(0);

  const stop = () => {
    run.current += 1;
    const sample = playing.current;
    playing.current = null;
    if (sample?.audio) {
      sample.audio.pause();
      // Safari may still be loading it: let go of the sample before its URL goes.
      sample.audio.removeAttribute('src');
      sample.audio.load();
    }
    if (sample?.url) URL.revokeObjectURL(sample.url);
    setPreview(null);
  };
  const stopRef = useRef(stop);
  stopRef.current = stop;
  useEffect(() => () => stopRef.current(), []);

  const play = async (choice: SpeechVoice) => {
    stop();
    const mine = run.current;
    setError(null);
    setPreview({ voice: choice, state: 'loading' });
    try {
      const res = await fetch(SPEAK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: SPEECH_VOICE_SAMPLE, voice: choice }),
      });
      if (!res.ok) throw new Error(await readError(res));
      const blob = await res.blob();
      if (run.current !== mine) return;
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      playing.current = { audio, url };
      const done = () => {
        if (run.current === mine) stop();
      };
      audio.addEventListener('ended', done);
      audio.addEventListener('error', done);
      setPreview({ voice: choice, state: 'playing' });
      await audio.play();
    } catch (err) {
      if (run.current !== mine) return;
      stop();
      setError(err instanceof Error ? err.message : 'Could not play that voice');
    }
  };

  return (
    <div className="space-y-6">
      <AgentApprovals />
      <AgentMemories />
      {canManageKeys && <AgentApiKeys />}
      {error && <ErrorBanner>{error}</ErrorBanner>}
      <section className="rounded border border-white/10 bg-white/[0.03] p-4">
        <h2 className="font-mono text-xs uppercase tracking-wide text-[var(--pyre-gold)]">Voice</h2>
        <p className="mt-1 text-xs text-white/50">
          The voice Pyre Agent speaks in, in voice chat and when it reads an answer aloud. Your
          choice is kept on this device.
        </p>
        <fieldset>
          <legend className="sr-only">Voice</legend>
          <ul className="mt-4 grid gap-2 sm:grid-cols-2">
            {SPEECH_VOICES.map((choice) => {
              const { label, description } = SPEECH_VOICE_CHOICES[choice];
              const chosen = choice === voice;
              const mine = preview?.voice === choice ? preview.state : null;
              return (
                <li
                  key={choice}
                  className={`flex items-center gap-3 rounded border p-3 transition-colors ${
                    chosen
                      ? 'border-[var(--pyre-gold)]/60 bg-[var(--pyre-gold)]/10'
                      : 'border-white/10 hover:border-white/30'
                  }`}
                >
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
                    <input
                      type="radio"
                      name="speech-voice"
                      value={choice}
                      checked={chosen}
                      onChange={() => setVoice(choice)}
                      className="size-4 shrink-0 accent-[var(--pyre-gold)]"
                    />
                    <span className="min-w-0">
                      <span className="block text-sm text-[var(--pyre-creme)]">
                        {label}
                        {choice === DEFAULT_SPEECH_VOICE && (
                          <span className="ml-2 font-mono text-[10px] uppercase tracking-wide text-white/40">
                            Default
                          </span>
                        )}
                      </span>
                      <span className="block text-xs text-white/50">{description}</span>
                    </span>
                  </label>
                  <button
                    type="button"
                    className={`${buttonClass} inline-flex shrink-0 items-center gap-1.5`}
                    aria-label={mine ? `Stop ${label}` : `Preview ${label}`}
                    onClick={() => (mine ? stop() : void play(choice))}
                  >
                    {mine === 'loading' && <WorkingSpinner />}
                    {mine ? 'Stop' : 'Preview'}
                  </button>
                </li>
              );
            })}
          </ul>
        </fieldset>
      </section>
    </div>
  );
}
