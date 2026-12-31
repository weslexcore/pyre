// Claude is called straight at Anthropic: a request Anthropic refuses fails
// with its reason, nothing falls back to AI Gateway, and what a call cost is
// worked out from its tokens.

import { generateText } from 'ai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import agent from '../agent/agent';
import { type ClaudeModel, claude, claudeCost } from '../agent/lib/claude';
import { KNOWLEDGE_MODELS, MODEL_OPTIONS, SCHEDULER_MODEL, SUGGESTER_MODEL } from '../agent/lib/models';

const OPUS: ClaudeModel = 'anthropic/claude-opus-5.6';

const requests: { url: string; body: Record<string, unknown> }[] = [];

function answerWith(status: number, body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL, init?: RequestInit) => {
      requests.push({ url: String(url), body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    })
  );
}

const refusal = (type: string, message: string) => ({ type: 'error', error: { type, message } });

const ask = (model: ClaudeModel = OPUS) =>
  generateText({ model: claude(model), prompt: 'Hello', reasoning: 'low', ...MODEL_OPTIONS });

beforeEach(() => {
  requests.length = 0;
  vi.stubEnv('ANTHROPIC_API_KEY', 'test-key');
  vi.stubEnv('AI_GATEWAY_API_KEY', 'gateway-key');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('claude', () => {
  it('fails with the reason when the account is out of credit, after one request', async () => {
    const reason = 'Your credit balance is too low to access the Anthropic API.';
    answerWith(400, refusal('invalid_request_error', reason));
    await expect(ask()).rejects.toThrow(reason);
    expect(requests.map((r) => new URL(r.url).host)).toEqual(['api.anthropic.com']);
  });

  it('says whose key it is when the key is refused', async () => {
    answerWith(401, refusal('authentication_error', 'invalid x-api-key'));
    await expect(ask()).rejects.toThrow(
      'Anthropic refused the ANTHROPIC_API_KEY of this app: invalid x-api-key'
    );
  });

  it('throws without a key, even with a gateway key set', () => {
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    expect(() => claude(OPUS)).toThrow('ANTHROPIC_API_KEY is not set');
  });

  it('asks for the model by Anthropic’s id, with the agent’s thinking options', async () => {
    answerWith(200, {
      type: 'message',
      id: 'msg_1',
      role: 'assistant',
      model: 'claude-opus-5-6',
      content: [{ type: 'text', text: 'Hi.' }],
      stop_reason: 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: 3, output_tokens: 2 },
    });
    for (const model of new Set([...Object.values(KNOWLEDGE_MODELS), SCHEDULER_MODEL, SUGGESTER_MODEL])) {
      expect((await ask(model)).text).toBe('Hi.');
    }
    expect(requests.map((r) => r.body.model)).toEqual([
      'claude-haiku-5-5',
      'claude-sonnet-5-6',
      'claude-opus-5-6',
    ]);
    for (const { body } of requests) {
      expect(body.thinking).toEqual({
        type: 'adaptive',
        display: 'summarized',
        block_binding: { prefix_mismatch_behavior: 'drop_block' },
      });
      expect(body.output_config).toEqual({ effort: 'low' });
    }
  });
});

describe('the agent’s model', () => {
  type Handler = (event: unknown, ctx: unknown) => { model: unknown; modelContextWindowTokens?: number };
  const events = (agent.model as unknown as { events: Record<string, Handler> }).events;

  it('is never a string, which eve would send through AI Gateway', () => {
    // eve takes a model object at step.started only.
    expect(Object.keys(events)).toEqual(['step.started']);
    const picked = events['step.started']({}, { session: { auth: { current: null, initiator: null } } });
    expect(picked.model).toMatchObject({ provider: 'anthropic.messages', modelId: 'claude-opus-5-6' });
    expect(picked.modelContextWindowTokens).toBe(1_000_000);
  });
});

describe('claudeCost', () => {
  it('prices what was read from and written to the cache apart from the rest', () => {
    const usage = {
      inputTokens: 1_000_000,
      cacheReadTokens: 700_000,
      cacheWriteTokens: 200_000,
      outputTokens: 10_000,
    };
    // 0.1M at $4, 0.7M at $0.20, 0.2M at $5, 0.01M at $20.
    expect(claudeCost(OPUS, usage)).toBeCloseTo(0.4 + 0.14 + 1 + 0.2, 10);
    expect(claudeCost('anthropic/claude-sonnet-5.6', usage)).toBeCloseTo(0.2 + 0.07 + 0.5 + 0.1, 10);
  });

  it('charges Haiku’s higher price once the prompt is over 100k', () => {
    const haiku = 'anthropic/claude-haiku-5.5';
    expect(claudeCost(haiku, { inputTokens: 100_000, outputTokens: 1000 })).toBeCloseTo(0.0105, 10);
    expect(claudeCost(haiku, { inputTokens: 100_001, outputTokens: 1000 })).toBeCloseTo(0.0525005, 10);
  });

  it('is unknown, not zero, when the tokens were not reported', () => {
    expect(claudeCost(OPUS, { outputTokens: 5 })).toBeUndefined();
    expect(claudeCost(OPUS, {})).toBeUndefined();
  });
});
