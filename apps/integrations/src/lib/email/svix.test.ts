import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifySvixSignature } from './svix';

const secret = `whsec_${Buffer.from('test-secret').toString('base64')}`;
const now = 1_766_300_000;

function sign(body: string, id = 'msg_1', ts = now): Headers {
  const signature = createHmac('sha256', Buffer.from('test-secret'))
    .update(`${id}.${ts}.${body}`)
    .digest('base64');
  return new Headers({
    'svix-id': id,
    'svix-timestamp': String(ts),
    'svix-signature': `v1,${signature}`,
  });
}

describe('verifySvixSignature', () => {
  it('accepts a body signed with the secret', () => {
    expect(verifySvixSignature('{"a":1}', sign('{"a":1}'), secret, now)).toBe(true);
  });

  it('refuses a changed body, an old timestamp, or missing headers', () => {
    expect(verifySvixSignature('{"a":2}', sign('{"a":1}'), secret, now)).toBe(false);
    expect(verifySvixSignature('{}', sign('{}', 'msg_1', now - 600), secret, now)).toBe(false);
    expect(verifySvixSignature('{}', new Headers(), secret, now)).toBe(false);
  });
});
