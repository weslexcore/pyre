// Size bounds for voice chat with Pyre Agent, shared by its two routes
// (/api/admin/voice-transcribe, /api/admin/voice-speak) and the chat's
// microphone (components/admin/useVoiceChat). Client-bundle-safe.

/** What the microphone's audio is resampled to before it is sent: enough for speech. */
export const VOICE_SAMPLE_RATE = 16_000;

/** One spoken turn is cut off here, so a room that never goes quiet still ends. */
export const MAX_UTTERANCE_MS = 45_000;

/**
 * The most base64 one turn can be: MAX_UTTERANCE_MS of 16-bit mono WAV plus
 * its header, with room to spare. Well inside the function's body limit.
 */
export const MAX_AUDIO_BASE64_LENGTH = 2_200_000;

/** How fast answers are said, as a multiple of the voice's own pace: the choices, and the bounds the route holds to. */
export const SPEECH_SPEEDS = [1, 1.25, 1.5, 2, 0.75] as const;
export const MIN_SPEECH_SPEED = 0.5;
export const MAX_SPEECH_SPEED = 2;

/** A speed from anywhere (storage, a request) as one the voice can take; 1 when it is not a number. */
export function clampSpeechSpeed(value: unknown): number {
  const speed = typeof value === 'number' ? value : Number.NaN;
  if (!Number.isFinite(speed)) return 1;
  return Math.min(MAX_SPEECH_SPEED, Math.max(MIN_SPEECH_SPEED, speed));
}

/** One request's worth of text to say aloud. */
export const MAX_SPEECH_TEXT = 1_200;
