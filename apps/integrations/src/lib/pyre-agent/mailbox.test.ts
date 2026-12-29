import { describe, expect, it } from 'vitest';
import {
  agentRecipient,
  automatedReason,
  bareAddress,
  checkSender,
  headerValues,
  htmlToText,
  mailboxFrom,
  messageIdOf,
  newThreadToken,
  parseRawHeaders,
  replyAllTo,
  replySubject,
  stripQuotedReply,
  threadAddress,
  threadingHeaders,
} from './mailbox';

// Pyre Agent's mailbox decides who may set the agent off by email, so the
// checks here are the ones that keep a forged or automated email out.

const mailbox = mailboxFrom('Agent@Agent.PyreSauna.com')!;
const TRUSTED = ['amazonses.com'];

describe('mailboxFrom', () => {
  it('normalises the address and builds the From line', () => {
    expect(mailbox).toEqual({
      address: 'agent@agent.pyresauna.com',
      local: 'agent',
      domain: 'agent.pyresauna.com',
      from: 'Pyre Agent <agent@agent.pyresauna.com>',
    });
    expect(mailboxFrom('agent@agent.pyresauna.com', 'Pyre <Bot>')?.from).toBe(
      'Pyre Bot <agent@agent.pyresauna.com>'
    );
  });

  it('is off without a usable address, or with a plus in it', () => {
    expect(mailboxFrom(undefined)).toBeNull();
    expect(mailboxFrom('not an address')).toBeNull();
    expect(mailboxFrom('agent+x@agent.pyresauna.com')).toBeNull();
  });
});

describe('agentRecipient and threadAddress', () => {
  it('finds the thread token in the address a reply was sent to', () => {
    const token = newThreadToken();
    const address = threadAddress(mailbox, token);
    expect(address).toBe(`agent+${token}@agent.pyresauna.com`);
    // A mail client may change the case of an address on the way back.
    expect(agentRecipient(mailbox, [address.toUpperCase()])).toEqual({ addressed: true, token });
    expect(address).toBe(address.toLowerCase());
    expect(agentRecipient(mailbox, [`Pyre Agent <${address}>`])).toEqual({
      addressed: true,
      token,
    });
  });

  it('is addressed with no token for the bare address, in any case', () => {
    expect(agentRecipient(mailbox, ['AGENT@agent.pyresauna.com'])).toEqual({
      addressed: true,
      token: null,
    });
  });

  it('is not addressed for anyone else, or a lookalike domain', () => {
    expect(agentRecipient(mailbox, ['hello@pyresauna.com'])).toEqual({ addressed: false });
    expect(agentRecipient(mailbox, ['agent@agent.pyresauna.com.evil.test'])).toEqual({
      addressed: false,
    });
    expect(agentRecipient(mailbox, ['other@agent.pyresauna.com'])).toEqual({ addressed: false });
  });

  it('ignores a malformed token rather than trusting it', () => {
    expect(agentRecipient(mailbox, ['agent+short@agent.pyresauna.com'])).toEqual({
      addressed: true,
      token: null,
    });
  });
});

describe('replyAllTo', () => {
  const wes = 'wes@pyresauna.com';

  it('is everyone on the email but its sender and the agent, once each', () => {
    expect(
      replyAllTo(mailbox, wes, [
        'Pyre Agent <agent+0123456789abcdef@agent.pyresauna.com>',
        'Wes <WES@pyresauna.com>',
        'Sam <sam@pyresauna.com>',
        'sam@pyresauna.com',
        'vendor@towels.test',
        'not an address',
      ])
    ).toEqual(['sam@pyresauna.com', 'vendor@towels.test']);
  });

  it('is nobody when the agent was blind copied', () => {
    expect(replyAllTo(mailbox, wes, ['vendor@towels.test'])).toEqual([]);
  });
});

describe('bareAddress', () => {
  it('takes the address out of a display form, lowercased', () => {
    expect(bareAddress('Wes McLaughlin <Wes@PyreSauna.com>')).toBe('wes@pyresauna.com');
    expect(bareAddress('wes@pyresauna.com')).toBe('wes@pyresauna.com');
    expect(bareAddress('Wes')).toBe('');
    expect(bareAddress(null)).toBe('');
  });
});

describe('checkSender', () => {
  const from = 'wes@pyresauna.com';

  it('accepts a DMARC pass from a trusted server', () => {
    expect(
      checkSender(
        [
          'amazonses.com; spf=pass smtp.mailfrom=pyresauna.com; dkim=pass header.i=@pyresauna.com; dmarc=pass header.from=pyresauna.com;',
        ],
        from,
        TRUSTED
      )
    ).toEqual({ ok: true, method: 'dmarc' });
  });

  it('accepts aligned DKIM or SPF when there is no DMARC result', () => {
    expect(checkSender(['amazonses.com; dkim=pass header.d=pyresauna.com'], from, TRUSTED)).toEqual(
      {
        ok: true,
        method: 'dkim',
      }
    );
    expect(
      checkSender(
        ['amazonses.com; spf=pass smtp.mailfrom=bounce@mail.pyresauna.com'],
        from,
        TRUSTED
      )
    ).toEqual({ ok: true, method: 'spf' });
  });

  it('refuses DKIM or SPF that pass for some other domain', () => {
    expect(
      checkSender(
        ['amazonses.com; dkim=pass header.d=evil.test; spf=pass smtp.mailfrom=evil.test'],
        from,
        TRUSTED
      ).ok
    ).toBe(false);
  });

  it('refuses a DMARC fail even when something else passed', () => {
    expect(
      checkSender(
        ['amazonses.com; dkim=pass header.d=pyresauna.com; dmarc=fail header.from=pyresauna.com'],
        from,
        TRUSTED
      )
    ).toEqual({ ok: false, reason: 'DMARC failed' });
  });

  it('ignores results a server we do not trust wrote, such as one the sender added', () => {
    const check = checkSender(
      ['mx.evil.test; dmarc=pass header.from=pyresauna.com'],
      from,
      TRUSTED
    );
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.reason).toContain('mx.evil.test');
  });

  it('counts only the topmost result, whoever a lower one says it is from', () => {
    const forged = 'amazonses.com; dmarc=pass header.from=pyresauna.com';
    expect(
      checkSender(
        ['amazonses.com; spf=fail smtp.mailfrom=evil.test; dkim=none; dmarc=none', forged],
        from,
        TRUSTED
      ).ok
    ).toBe(false);
    expect(checkSender(['mx.other.test; spf=fail', forged], from, TRUSTED).ok).toBe(false);
  });

  it('reads no result out of a comment or a quoted address the sender chose', () => {
    for (const planted of [
      'amazonses.com; spf=pass smtp.mailfrom="x; dmarc=pass header.from=pyresauna.com"@evil.test',
      'amazonses.com; spf=none (from evil.test; dmarc=pass header.from=pyresauna.com;) client-ip=1.2.3.4',
    ]) {
      expect(checkSender([planted], from, TRUSTED).ok).toBe(false);
    }
  });

  it('fails closed with no trusted server configured, naming what it saw', () => {
    const check = checkSender(['amazonses.com; dmarc=pass header.from=pyresauna.com'], from, []);
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.reason).toContain('seen: amazonses.com');
  });

  it('fails closed with no results at all', () => {
    expect(checkSender([], from, TRUSTED).ok).toBe(false);
  });
});

describe('parseRawHeaders and headerValues', () => {
  it('keeps headers in order and unfolds continued lines, stopping at the body', () => {
    const raw =
      'Authentication-Results: amazonses.com;\r\n spf=pass smtp.mailfrom=pyresauna.com\r\n' +
      'From: Wes <wes@pyresauna.com>\r\n' +
      'Authentication-Results: other.test; dmarc=pass\r\n\r\nBody: not a header';
    const headers = parseRawHeaders(raw);
    expect(headerValues(headers, 'Authentication-Results')).toEqual([
      'amazonses.com; spf=pass smtp.mailfrom=pyresauna.com',
      'other.test; dmarc=pass',
    ]);
    expect(headerValues(headers, 'body')).toEqual([]);
  });

  it('reads a header record case-insensitively', () => {
    expect(headerValues({ 'Auto-Submitted': 'auto-replied' }, 'auto-submitted')).toEqual([
      'auto-replied',
    ]);
  });
});

describe('automatedReason', () => {
  const person = 'wes@pyresauna.com';

  it('is null for a message a person wrote', () => {
    expect(automatedReason({ Subject: 'Hi' }, person, mailbox)).toBeNull();
    expect(automatedReason({ 'Auto-Submitted': 'no' }, person, mailbox)).toBeNull();
  });

  it('catches auto-replies, bulk and list mail, bounces, and the agent itself', () => {
    expect(automatedReason({ 'Auto-Submitted': 'auto-replied' }, person, mailbox)).toBe(
      'auto-submitted'
    );
    expect(automatedReason({ Precedence: 'bulk' }, person, mailbox)).toBe('bulk');
    expect(automatedReason({ 'List-Id': '<team.example>' }, person, mailbox)).toBe('list-mail');
    expect(automatedReason({ 'X-Autoreply': 'yes' }, person, mailbox)).toBe('auto-reply');
    expect(automatedReason({}, 'mailer-daemon@pyresauna.com', mailbox)).toBe('system-sender');
    expect(automatedReason({}, 'agent@agent.pyresauna.com', mailbox)).toBe('from-agent');
  });
});

describe('stripQuotedReply', () => {
  it('keeps the new words above the quoted thread', () => {
    const text =
      'Thanks, and how many robes?\n\nOn Mon, Dec 21, 2026 at 9:00 AM Pyre Agent <agent@agent.pyresauna.com>\nwrote:\n> You have 38 towels.';
    expect(stripQuotedReply(text)).toBe('Thanks, and how many robes?');
  });

  it('drops quote lines and stops at an Outlook header', () => {
    expect(stripQuotedReply('Yes please\n> earlier\n\nFrom: Pyre Agent\nSent: today')).toBe(
      'Yes please'
    );
    expect(stripQuotedReply('Do it\n-----Original Message-----\nold')).toBe('Do it');
    expect(stripQuotedReply('Do it\n________________________________\nFrom: A\nTo: B\nold')).toBe(
      'Do it'
    );
  });

  it('keeps a reply written below or between the quotes', () => {
    expect(
      stripQuotedReply(
        'On Mon, Dec 21, 2026 Pyre Agent wrote:\n\n> You have 38 towels.\n> Order more?\n\nYes, order 40 more'
      )
    ).toBe('Yes, order 40 more');
  });

  it('stops at a quoted thread whose lines are not marked', () => {
    expect(stripQuotedReply('Yes\n\nOn Mon, Pyre Agent wrote:\nYou have 38 towels.')).toBe('Yes');
  });

  it('keeps an ordinary line that starts "From:"', () => {
    const text = 'Book the shuttle.\nFrom: the hotel\nit leaves at 9';
    expect(stripQuotedReply(text)).toBe(text);
  });

  it('keeps a forwarded email, by its marker or its subject', () => {
    expect(
      stripQuotedReply(
        'What do you think?\n\n---------- Forwarded message ---------\nFrom: Vendor <v@x.test>\nSubject: Quote\n\n400 dollars'
      )
    ).toContain('400 dollars');
    expect(
      stripQuotedReply('Thoughts?\n\nBegin forwarded message:\n\n> From: Vendor\n> 400 dollars')
    ).toContain('\n400 dollars');
    expect(
      stripQuotedReply('Thoughts?\n\nFrom: Vendor\nSent: today\n\n400 dollars', 'FW: Quote')
    ).toContain('400 dollars');
    // A reply to a forwarded email is still a reply.
    expect(
      stripQuotedReply('Yes\n\nFrom: Vendor\nSent: today\n\n400 dollars', 'RE: FW: Quote')
    ).toBe('Yes');
  });
});

describe('htmlToText', () => {
  const words = (html: string) => stripQuotedReply(htmlToText(html));

  it('turns blocks into lines, drops tags and quoted history, decodes entities', () => {
    const quote =
      '<div class="gmail_quote"><div>On Mon, Pyre Agent wrote:<br></div><blockquote>old<blockquote>older</blockquote>old</blockquote></div>';
    expect(words(`<div>How many towels &amp; robes?</div><div>Thanks</div>${quote}`)).toBe(
      'How many towels & robes?\nThanks'
    );
    expect(words(`${quote}<div>Yes, order more</div>`)).toBe('Yes, order more');
    expect(words('<p>a<br>b</p><blockquote>old</blockquote>')).toBe('a\nb');
  });

  it('decodes numeric entities in either case, and leaves one that names no character', () => {
    expect(htmlToText('it&#39;s it&#x27;s it&#X27;s')).toBe("it's it's it's");
    expect(htmlToText('a&#9999999;b &#x110000; &#0;')).toBe('a&#9999999;b &#x110000; &#0;');
  });
});

describe('replySubject, messageIdOf and threadingHeaders', () => {
  it('adds Re: once', () => {
    expect(replySubject('Towels')).toBe('Re: Towels');
    expect(replySubject('RE: Towels')).toBe('RE: Towels');
    expect(replySubject('  ')).toBe('Re: Your email to Pyre Agent');
  });

  it('threads a reply under the email it answers', () => {
    expect(messageIdOf('abc@mail.test')).toBe('<abc@mail.test>');
    expect(messageIdOf('has space')).toBeNull();
    expect(threadingHeaders(['<a@x>', '<b@x>'], '<b@x>')).toEqual({
      'In-Reply-To': '<b@x>',
      References: '<a@x> <b@x>',
    });
    expect(threadingHeaders(['<a@x>'], null)).toEqual({});
  });
});
