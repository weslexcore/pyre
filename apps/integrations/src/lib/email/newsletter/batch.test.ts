import { describe, expect, it } from 'vitest';
import {
  batchFailure,
  batchKeyPrefix,
  buildBatch,
  matchBatchResults,
  NEWSLETTER_TEMPLATE,
  newBatchKey,
  newsletterSendKey,
} from './batch';

const template = {
  subject: '{{{first_name|Friend}}}, December',
  html: '<p>Hi {{{first_name|there}}}</p><a href="{{{UNSUBSCRIBE_URL}}}">Unsubscribe</a>',
  text: 'Hi {{{first_name|there}}}\nUnsubscribe: {{{UNSUBSCRIBE_URL}}}',
  plain: false,
};

describe('buildBatch', () => {
  it('gives each person their own copy, headers and tags', () => {
    const [ana, nameless] = buildBatch(
      template,
      [
        { email: 'ana@example.com', firstName: 'Ana', unsubscribeUrl: 'https://u/ana' },
        { email: 'b@example.com', firstName: null, unsubscribeUrl: 'https://u/b' },
      ],
      { from: 'Pyre <news@pyresauna.com>', campaign: 'newsletter-2026-12' }
    );
    expect(ana.payload).toMatchObject({
      from: 'Pyre <news@pyresauna.com>',
      to: 'ana@example.com',
      subject: 'Ana, December',
      html: '<p>Hi Ana</p><a href="https://u/ana">Unsubscribe</a>',
      text: 'Hi Ana\nUnsubscribe: https://u/ana',
      headers: {
        'List-Unsubscribe': '<https://u/ana>',
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
      tags: [
        { name: 'template', value: NEWSLETTER_TEMPLATE },
        { name: 'kind', value: 'marketing' },
        { name: 'campaign', value: 'newsletter-2026-12' },
      ],
    });
    expect(nameless.subject).toBe('Friend, December');
    expect(nameless.payload.html).toContain('Hi there');
  });
});

describe('keys', () => {
  it('claims one copy per person per issue', () => {
    expect(newsletterSendKey('n1', 'A@Example.com')).toBe('newsletter:n1:a@example.com');
  });

  it('gives every batch its own idempotency key, findable by its issue', () => {
    const a = newBatchKey('n1');
    expect(newBatchKey('n1')).not.toBe(a);
    expect(a.startsWith(batchKeyPrefix('n1'))).toBe(true);
    expect(a.startsWith(batchKeyPrefix('n2'))).toBe(false);
    expect(a.length).toBeLessThanOrEqual(256);
  });
});

describe('batchFailure', () => {
  it('reads a request Resend turned down as not sent', () => {
    expect(batchFailure({ name: 'validation_error', statusCode: 422 })).toBe('refused');
    expect(batchFailure({ name: 'rate_limit_exceeded', statusCode: 429 })).toBe('refused');
    // The status is part of Resend's error body and can be missing.
    expect(batchFailure({ name: 'missing_api_key' })).toBe('refused');
    expect(batchFailure({ statusCode: 403 })).toBe('refused');
  });

  it('does not assume a batch with no clear answer was not sent', () => {
    expect(batchFailure({ name: 'application_error', statusCode: null })).toBe('unknown');
    expect(batchFailure({ name: 'application_error', statusCode: 500 })).toBe('unknown');
    expect(batchFailure({ name: 'internal_server_error', statusCode: 503 })).toBe('unknown');
    expect(batchFailure({ name: 'concurrent_idempotent_requests', statusCode: 409 })).toBe(
      'unknown'
    );
    expect(batchFailure({ statusCode: 408 })).toBe('unknown');
    expect(batchFailure({})).toBe('unknown');
  });

  it('knows a key Resend already has means an earlier call got through', () => {
    expect(batchFailure({ name: 'invalid_idempotent_request', statusCode: 409 })).toBe('key-used');
  });
});

describe('matchBatchResults', () => {
  it('lines ids up with the accepted copies around the refused ones', () => {
    expect(
      matchBatchResults(3, [{ id: 'e1' }, { id: 'e3' }], [{ index: 1, message: 'bad address' }])
    ).toEqual([{ id: 'e1' }, { error: 'bad address' }, { id: 'e3' }]);
  });

  it('leaves ids off when the counts do not add up', () => {
    expect(matchBatchResults(2, [{ id: 'e1' }], [])).toEqual([{}, {}]);
  });
});
