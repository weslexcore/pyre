// Which voice Pyre Agent speaks in, chosen on /admin/ask/settings. The choice
// is this browser's, kept for next time, like the speech speed and the
// intelligence level, and is used from the next thing said.

import { useSyncExternalStore } from 'react';
import { DEFAULT_SPEECH_VOICE, parseSpeechVoice, type SpeechVoice } from '@/lib/voice/voices';

const VOICE_KEY = 'pyre-agent:voice';

// Shared by everything on the page (the settings page and the chat window
// over it), so a choice made in one is the other's too.
let current: SpeechVoice | null = null;
const listeners = new Set<() => void>();

function readSpeechVoice(): SpeechVoice {
  if (current === null) {
    try {
      current = parseSpeechVoice(window.localStorage.getItem(VOICE_KEY));
    } catch {
      current = DEFAULT_SPEECH_VOICE;
    }
  }
  return current;
}

function chooseSpeechVoice(voice: SpeechVoice): void {
  current = voice;
  try {
    if (voice === DEFAULT_SPEECH_VOICE) window.localStorage.removeItem(VOICE_KEY);
    else window.localStorage.setItem(VOICE_KEY, voice);
  } catch {
    // Not remembered, then.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  // Chosen in another tab.
  const onStorage = (event: StorageEvent) => {
    if (event.key !== VOICE_KEY && event.key !== null) return;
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

/** The chosen voice, and how to change it. */
export function useSpeechVoice(): [SpeechVoice, (voice: SpeechVoice) => void] {
  return [
    useSyncExternalStore(subscribe, readSpeechVoice, () => DEFAULT_SPEECH_VOICE),
    chooseSpeechVoice,
  ];
}
