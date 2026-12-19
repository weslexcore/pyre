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

/** One request's worth of text to say aloud. */
export const MAX_SPEECH_TEXT = 1_200;
