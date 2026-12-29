// A recording with no words in it is an answer ('') and not a failure: the AI
// SDK throws for it, and the chat tells the two apart.
import { NoTranscriptGeneratedError } from 'ai';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const transcribe = vi.fn();
const generateSpeech = vi.fn();
vi.mock('ai', async (original) => ({
  ...(await original<typeof import('ai')>()),
  createGateway: () => ({ transcription: (id: string) => id, speech: (id: string) => id }),
  transcribe: (options: unknown) => transcribe(options),
  generateSpeech: (options: unknown) => generateSpeech(options),
}));
vi.mock('@/lib/jev', () => ({ jevOptions: () => ({ apiKey: 'test' }) }));

const { speakText, transcribeTurn } = await import('./server');

describe('transcribeTurn', () => {
  beforeEach(() => {
    transcribe.mockReset();
  });

  it('returns the words, trimmed', async () => {
    transcribe.mockResolvedValue({ text: ' Hello there. ' });
    expect(await transcribeTurn(new Uint8Array(1))).toBe('Hello there.');
  });

  it('says which language to listen for, so a short recording is not taken for another', async () => {
    transcribe.mockResolvedValue({ text: 'Hello.' });
    await transcribeTurn(new Uint8Array(1));
    expect(transcribe.mock.calls[0]?.[0]).toMatchObject({
      providerOptions: { openai: { languages: ['en'] } },
    });
  });

  it('returns nothing when no words could be made out', async () => {
    transcribe.mockRejectedValue(new NoTranscriptGeneratedError({ responses: [] }));
    expect(await transcribeTurn(new Uint8Array(1))).toBe('');
  });

  it('passes a real failure on', async () => {
    transcribe.mockRejectedValue(new Error('gateway down'));
    await expect(transcribeTurn(new Uint8Array(1))).rejects.toThrow('gateway down');
  });
});

describe('speakText', () => {
  beforeEach(() => {
    generateSpeech.mockReset();
    generateSpeech.mockResolvedValue({
      audio: { uint8Array: new Uint8Array([1]), mediaType: 'audio/mpeg' },
    });
  });

  it('speaks in the voice asked for', async () => {
    await speakText('Hello.', 1, 'onyx');
    expect(generateSpeech.mock.calls[0]?.[0]).toMatchObject({ text: 'Hello.', voice: 'onyx' });
  });

  it('speaks in the default voice when none is asked for', async () => {
    await speakText('Hello.');
    expect(generateSpeech.mock.calls[0]?.[0]).toMatchObject({ voice: 'alloy' });
  });
});
