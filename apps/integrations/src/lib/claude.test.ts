import { APICallError, RetryError } from 'ai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { claude, claudeAvailable, claudeRefusal } from './claude';

const refused = (statusCode: number | undefined, message: string) =>
  new APICallError({
    message,
    url: 'https://api.anthropic.com/v1/messages',
    requestBodyValues: {},
    statusCode,
  });

afterEach(() => vi.unstubAllEnvs());

describe('claude', () => {
  it('is Anthropic’s own model, and off without a key even when the gateway has one', () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'test-key');
    expect(claude('anthropic/claude-haiku-5.5')).toMatchObject({
      provider: 'anthropic.messages',
      modelId: 'claude-haiku-5-5',
    });
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    vi.stubEnv('AI_GATEWAY_API_KEY', 'gateway-key');
    expect(claudeAvailable()).toBe(false);
    expect(claude('anthropic/claude-haiku-5.5')).toBeNull();
  });
});

describe('claudeRefusal', () => {
  it('gives Anthropic’s reason, also once the retries ran out', () => {
    const error = refused(400, 'Your credit balance is too low');
    expect(claudeRefusal(error)).toBe('Your credit balance is too low');
    const retried = new RetryError({
      message: 'Failed after 3 attempts.',
      reason: 'maxRetriesExceeded',
      errors: [refused(529, 'Overloaded')],
    });
    expect(claudeRefusal(retried)).toBe('Overloaded');
  });

  it('has nothing to say about a failure that was not Anthropic’s answer', () => {
    expect(claudeRefusal(refused(undefined, 'Cannot connect to API'))).toBeNull();
    expect(claudeRefusal(new Error('The suggested title is too long'))).toBeNull();
  });
});
