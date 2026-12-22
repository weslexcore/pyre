// Voice chat with Pyre Agent, the listening half: one spoken turn in, its
// words out. The chat's microphone (components/admin/useVoiceChat) decides
// where a turn ends and sends it here; the words then go to the assistant as
// any typed question does (knowledge-ask), so nothing about who may ask what
// changes.
//
//   POST { audio }  → { text }   audio: a WAV file, base64
//
// A turn still being said is sent too, as far as it has got, to show its words
// as they come; the chat marks those { partial: true }. They are answered the same.
//
// Gated on the Pyre Agent page grant, like the chat. The recording is passed
// to the transcription model and not kept.

import type { APIRoute } from 'astro';
import { gateMutation, json, readJsonBody } from '@/lib/http/route';
import { MAX_AUDIO_BASE64_LENGTH } from '@/lib/voice/limits';
import { transcribeTurn, voiceAvailable } from '@/lib/voice/server';
import { looksLikeWav } from '@/lib/voice/wav';

export const prerender = false;

const PAGE = '/admin/ask';

export const POST: APIRoute = async ({ cookies, request }) => {
  const gate = await gateMutation(cookies, request, PAGE);
  if (gate instanceof Response) return gate;
  const body = await readJsonBody(request);
  if (body instanceof Response) return body;

  if (!voiceAvailable()) return json({ error: 'Voice chat is not set up here' }, 503);

  const encoded = body.audio;
  if (typeof encoded !== 'string' || encoded.length === 0) {
    return json({ error: 'audio is required' }, 400);
  }
  if (encoded.length > MAX_AUDIO_BASE64_LENGTH) {
    return json({ error: 'That was too long to take in one go' }, 413);
  }
  let audio: Uint8Array;
  try {
    audio = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
  } catch {
    return json({ error: 'audio must be base64' }, 400);
  }
  if (!looksLikeWav(audio)) return json({ error: 'audio must be a WAV file' }, 400);

  try {
    return json({ text: (await transcribeTurn(audio)) ?? '' });
  } catch (error) {
    console.error('[voice-transcribe]', error);
    return json({ error: 'Could not make out what was said' }, 502);
  }
};
