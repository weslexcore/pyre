// Voice chat's two routes: who may call them, what they take, and that the
// model's failure is the route's 502 and never a thrown 500.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_AUDIO_BASE64_LENGTH, MAX_SPEECH_TEXT } from '@/lib/voice/limits';
import { encodeWav, toBase64 } from '@/lib/voice/wav';

const requirePage = vi.fn();
const assertSameOrigin = vi.fn();
const transcribeTurn = vi.fn();
const speakText = vi.fn();
let available = true;

vi.mock('@/lib/auth/admin', () => ({
  requirePage: (c: unknown, page: unknown) => requirePage(c, page),
  requireAnyPage: vi.fn(),
  assertSameOrigin: (request: unknown) => assertSameOrigin(request),
}));
vi.mock('@/lib/db', () => ({ getDb: () => null }));
vi.mock('@/lib/voice/server', () => ({
  voiceAvailable: () => available,
  transcribeTurn: (audio: Uint8Array) => transcribeTurn(audio),
  speakText: (text: string, speed: number, voice: string) => speakText(text, speed, voice),
}));

const { POST: transcribe } = await import('./voice-transcribe');
const { POST: speak } = await import('./voice-speak');

type Route = typeof transcribe;

function call(route: Route, body: unknown, contentType = 'application/json') {
  const request = new Request('https://app.test/api/admin/voice', {
    method: 'POST',
    headers: { 'Content-Type': contentType },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return route({ cookies: {}, request } as unknown as Parameters<Route>[0]) as Promise<Response>;
}

const WAV = toBase64(encodeWav(new Float32Array(1600), 16_000));

beforeEach(() => {
  vi.clearAllMocks();
  available = true;
  requirePage.mockResolvedValue({ user: { email: 'sam@pyresauna.com' } });
  assertSameOrigin.mockReturnValue(null);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe.each([
  ['voice-transcribe', transcribe, { audio: WAV }],
  ['voice-speak', speak, { text: 'Hello' }],
])('%s: the guard', (_name, route, body) => {
  it('is gated on the Pyre Agent page', async () => {
    requirePage.mockResolvedValue(new Response(null, { status: 403 }));
    expect((await call(route, body)).status).toBe(403);
    expect(requirePage).toHaveBeenCalledWith(expect.anything(), '/admin/ask');
    expect(transcribeTurn).not.toHaveBeenCalled();
    expect(speakText).not.toHaveBeenCalled();
  });

  it('turns away another origin', async () => {
    assertSameOrigin.mockReturnValue(new Response(null, { status: 403 }));
    expect((await call(route, body)).status).toBe(403);
  });

  it('takes JSON only', async () => {
    expect((await call(route, JSON.stringify(body), 'text/plain')).status).toBe(415);
  });

  it('says so when no model can be reached', async () => {
    available = false;
    expect((await call(route, body)).status).toBe(503);
  });
});

describe('voice-transcribe', () => {
  it('returns what was said', async () => {
    transcribeTurn.mockResolvedValue('When is my next shift?');
    const res = await call(transcribe, { audio: WAV });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ text: 'When is my next shift?' });
    const sent = transcribeTurn.mock.calls[0]?.[0] as Uint8Array;
    expect(sent).toHaveLength(44 + 3200);
  });

  it('needs audio, as base64, that is a WAV file, of a size', async () => {
    expect((await call(transcribe, {})).status).toBe(400);
    expect((await call(transcribe, { audio: '***' })).status).toBe(400);
    expect((await call(transcribe, { audio: btoa('not a wav file at all') })).status).toBe(400);
    const tooLong = 'A'.repeat(MAX_AUDIO_BASE64_LENGTH + 1);
    expect((await call(transcribe, { audio: tooLong })).status).toBe(413);
    expect(transcribeTurn).not.toHaveBeenCalled();
  });

  it('answers 502 when the model fails', async () => {
    transcribeTurn.mockRejectedValue(new Error('gateway down'));
    expect((await call(transcribe, { audio: WAV })).status).toBe(502);
  });
});

describe('voice-speak', () => {
  it('returns the audio', async () => {
    speakText.mockResolvedValue({ bytes: new Uint8Array([1, 2, 3]), mediaType: 'audio/mpeg' });
    const res = await call(speak, { text: '  Hello there.  ' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('audio/mpeg');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect(speakText).toHaveBeenCalledWith('Hello there.', 1, 'alloy');
  });

  it('takes a speed, held to what the voice can do', async () => {
    speakText.mockResolvedValue({ bytes: new Uint8Array([1]), mediaType: 'audio/mpeg' });
    await call(speak, { text: 'Hello', speed: 1.5 });
    await call(speak, { text: 'Hello', speed: 9 });
    await call(speak, { text: 'Hello', speed: 'fast' });
    expect(speakText.mock.calls.map((c) => c[1])).toEqual([1.5, 2, 1]);
  });

  it('takes a voice, and uses the default for one it does not know', async () => {
    speakText.mockResolvedValue({ bytes: new Uint8Array([1]), mediaType: 'audio/mpeg' });
    await call(speak, { text: 'Hello', voice: 'onyx' });
    await call(speak, { text: 'Hello', voice: 'someone-else' });
    await call(speak, { text: 'Hello', voice: 7 });
    expect(speakText.mock.calls.map((c) => c[2])).toEqual(['onyx', 'alloy', 'alloy']);
  });

  it('needs text, of a size', async () => {
    expect((await call(speak, { text: '   ' })).status).toBe(400);
    expect((await call(speak, { text: 'a'.repeat(MAX_SPEECH_TEXT + 1) })).status).toBe(413);
    expect(speakText).not.toHaveBeenCalled();
  });

  it('answers 502 when the model fails', async () => {
    speakText.mockRejectedValue(new Error('gateway down'));
    expect((await call(speak, { text: 'Hello' })).status).toBe(502);
  });
});
