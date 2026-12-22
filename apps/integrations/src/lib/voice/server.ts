// Voice chat's two model calls: a spoken turn to text, and an answer to
// speech. Both go through the AI Gateway with the credentials every model
// call in this app uses (lib/jev.ts): Vercel OIDC when deployed, a key
// locally. Server-only.

import { createGateway, generateSpeech, NoTranscriptGeneratedError, transcribe } from 'ai';
import { jevOptions } from '@/lib/jev';
import { DEFAULT_SPEECH_VOICE, type SpeechVoice } from '@/lib/voice/voices';

export const TRANSCRIBE_MODEL = 'openai/gpt-4o-mini-transcribe';
/**
 * The language people talk to the assistant in. Left to guess, the model
 * takes a short or quiet recording (a turn's first second, a cough, the room)
 * for some other language and writes it down in that one's script.
 */
export const TRANSCRIBE_LANGUAGE = 'en';
/** Its voices are lib/voice/voices: change the two together. */
export const SPEECH_MODEL = 'openai/tts-1';

const TIMEOUT_MS = 30_000;

function voiceGateway(): ReturnType<typeof createGateway> | null {
  const options = jevOptions();
  if (!options) return null;
  return createGateway(options.apiKey ? { apiKey: options.apiKey } : {});
}

/** Whether voice chat can reach its models here. */
export function voiceAvailable(): boolean {
  return jevOptions() !== null;
}

/**
 * What was said in this recording: empty when no words could be made out in
 * it, null when no model can be reached.
 */
export async function transcribeTurn(audio: Uint8Array): Promise<string | null> {
  const gateway = voiceGateway();
  if (!gateway) return null;
  try {
    const { text } = await transcribe({
      model: gateway.transcription(TRANSCRIBE_MODEL),
      audio,
      providerOptions: { openai: { language: TRANSCRIBE_LANGUAGE } },
      abortSignal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return text.trim();
  } catch (error) {
    // The SDK throws when the transcript is empty; that is an answer, not a failure.
    if (NoTranscriptGeneratedError.isInstance(error)) return '';
    throw error;
  }
}

/** This text said aloud in this voice, as an audio file, or null when no model can be reached. */
export async function speakText(
  text: string,
  speed = 1,
  voice: SpeechVoice = DEFAULT_SPEECH_VOICE
): Promise<{ bytes: Uint8Array; mediaType: string } | null> {
  const gateway = voiceGateway();
  if (!gateway) return null;
  const { audio } = await generateSpeech({
    model: gateway.speech(SPEECH_MODEL),
    text,
    voice,
    outputFormat: 'mp3',
    ...(speed !== 1 ? { speed } : {}),
    abortSignal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return { bytes: audio.uint8Array, mediaType: audio.mediaType || 'audio/mpeg' };
}
