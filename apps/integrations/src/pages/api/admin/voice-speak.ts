// Voice chat with Pyre Agent, the talking half: a piece of an answer in, the
// audio of it being said out. The chat asks for an answer a few sentences at
// a time (lib/voice/speakable) so the voice starts before the whole of it is
// ready.
//
//   POST { text }  → the audio (audio/mpeg)
//
// Gated on the Pyre Agent page grant, like the chat.

import type { APIRoute } from 'astro';
import { gateMutation, json, readJsonBody } from '@/lib/http/route';
import { MAX_SPEECH_TEXT } from '@/lib/voice/limits';
import { speakText, voiceAvailable } from '@/lib/voice/server';

export const prerender = false;

const PAGE = '/admin/ask';

export const POST: APIRoute = async ({ cookies, request }) => {
  const gate = await gateMutation(cookies, request, PAGE);
  if (gate instanceof Response) return gate;
  const body = await readJsonBody(request);
  if (body instanceof Response) return body;

  if (!voiceAvailable()) return json({ error: 'Voice chat is not set up here' }, 503);

  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) return json({ error: 'text is required' }, 400);
  if (text.length > MAX_SPEECH_TEXT) return json({ error: 'text is too long' }, 413);

  try {
    const spoken = await speakText(text);
    if (!spoken) return json({ error: 'Voice chat is not set up here' }, 503);
    return new Response(spoken.bytes as BodyInit, {
      headers: { 'Content-Type': spoken.mediaType, 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    console.error('[voice-speak]', error);
    return json({ error: 'Could not say that aloud' }, 502);
  }
};
