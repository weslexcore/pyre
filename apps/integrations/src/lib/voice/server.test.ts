// A recording with no words in it is an answer ('') and not a failure: the AI
// SDK throws for it, and the chat tells the two apart.
import { NoTranscriptGeneratedError } from 'ai';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const transcribe = vi.fn();
vi.mock('ai', async (original) => ({
  ...(await original<typeof import('ai')>()),
  createGateway: () => ({ transcription: (id: string) => id }),
  transcribe: (options: unknown) => transcribe(options),
}));
vi.mock('@/lib/jev', () => ({ jevOptions: () => ({ apiKey: 'test' }) }));

const { transcribeTurn } = await import('./server');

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
      providerOptions: { openai: { language: 'en' } },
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
