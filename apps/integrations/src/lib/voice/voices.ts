// The voices Pyre Agent can speak in: the ones the speech model
// (lib/voice/server, openai/tts-1) takes. Shared by the speak route, which
// holds a request to this list, and the settings page a person picks one on
// (/admin/ask/settings). Client-bundle-safe.

export const SPEECH_VOICES = [
  'alloy',
  'ash',
  'coral',
  'echo',
  'fable',
  'onyx',
  'nova',
  'sage',
  'shimmer',
] as const;

export type SpeechVoice = (typeof SPEECH_VOICES)[number];

export const DEFAULT_SPEECH_VOICE: SpeechVoice = 'alloy';

/** Each voice as the settings page names and describes it. */
export const SPEECH_VOICE_CHOICES: Record<SpeechVoice, { label: string; description: string }> = {
  alloy: { label: 'Alloy', description: 'Neutral and balanced' },
  ash: { label: 'Ash', description: 'Warm and conversational' },
  coral: { label: 'Coral', description: 'Warm and friendly' },
  echo: { label: 'Echo', description: 'Calm and measured' },
  fable: { label: 'Fable', description: 'Expressive, with a British lean' },
  onyx: { label: 'Onyx', description: 'Deep and steady' },
  nova: { label: 'Nova', description: 'Bright and energetic' },
  sage: { label: 'Sage', description: 'Calm and soft' },
  shimmer: { label: 'Shimmer', description: 'Clear and gentle' },
};

/** What a voice says when it is tried out on the settings page. */
export const SPEECH_VOICE_SAMPLE = 'Hi, this is Pyre Agent. This is how I sound when I answer you.';

/** The voice named by untrusted input (storage, a request), or the default. */
export function parseSpeechVoice(raw: unknown): SpeechVoice {
  return SPEECH_VOICES.find((voice) => voice === raw) ?? DEFAULT_SPEECH_VOICE;
}
