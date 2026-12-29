import { describe, expect, it } from 'vitest';
import { agentPlainText, pyreAgentEmailText, pyreAgentReplyText } from './pyre-agent-text';
import { EMAIL_TEMPLATES } from './registry';

const URL = 'https://example.test/admin/ask?c=s1';

describe('agentPlainText', () => {
  it('writes a table a row at a time', () => {
    expect(
      agentPlainText(
        'Low:\n\n| Item | On hand | Vendor |\n| :--- | ---: | --- |\n| **Towels** | 38 | Uline |\n| Oil | 1 | |\n\nDone.'
      )
    ).toBe('Low:\n\n- Towels: On hand 38, Vendor Uline\n- Oil: On hand 1\n\nDone.');
  });

  it('writes links out and drops the marks', () => {
    expect(agentPlainText('## Today\n\nYou have **38**. See [stock](https://x.test/a).')).toBe(
      'Today\n\nYou have 38. See stock (https://x.test/a).'
    );
  });

  it('keeps code, lists and a lone pipe as they are', () => {
    expect(agentPlainText('- a | b\n- c\n\n```\n**x** | y\n--|--\n```')).toBe(
      '- a | b\n- c\n\n**x** | y\n--|--'
    );
  });
});

describe('an email Pyre Agent wrote', () => {
  const base = { senderName: 'Wes', subject: 'Re-order', bodyMd: 'Towels are low.' };

  it('is the words, who it is from, and a link back to the conversation', () => {
    expect(pyreAgentEmailText({ ...base, replyReaches: 'agent', conversationUrl: URL })).toBe(
      `Towels are low.\n\n----------\n\nSent by Pyre Agent for Wes. Reply to carry on the conversation.\n\nOpen the conversation: ${URL}`
    );
    expect(pyreAgentEmailText({ ...base, routineTitle: 'Weekly' })).toContain(
      'from Wes\'s routine "Weekly"'
    );
  });

  it('tells a colleague whether they were given the conversation', () => {
    const emailOnly = pyreAgentEmailText({ ...base, replyReaches: 'both' });
    expect(emailOnly).toContain('which you cannot see');
    expect(emailOnly).not.toContain('Open the conversation');
    const shared = pyreAgentEmailText({
      ...base,
      replyReaches: 'both',
      chatShared: true,
      conversationUrl: URL,
    });
    expect(shared).toContain('you can read all of it');
    expect(shared).toContain(URL);
    expect(shared).not.toContain('which you cannot see');
  });
});

describe("Pyre Agent's answer to an email", () => {
  const base = { subject: 'Re: Towels', bodyMd: 'You have **38**.' };

  it('has what is waiting, who can read it, and the link', () => {
    const text = pyreAgentReplyText({
      ...base,
      pendingNote: '1 proposed change is waiting.',
      sharedNote: 'Shared with Sam Staff.',
      conversationUrl: URL,
    });
    expect(text).toMatch(/^You have 38\.\n\n1 proposed change is waiting\./);
    expect(text).toContain('Shared with Sam Staff.');
    expect(text).toContain(`Open the conversation: ${URL}`);
  });

  it('has no link for someone who cannot open the conversation', () => {
    expect(pyreAgentReplyText(base)).not.toContain('Open the conversation');
  });
});

it('sends both as text alone, under the subject they were given', () => {
  const reply = { subject: 'Re: Towels', bodyMd: 'x' };
  const email = { ...reply, senderName: 'Wes' };
  expect(EMAIL_TEMPLATES['pyre-agent-reply'].subject(reply)).toBe('Re: Towels');
  expect(EMAIL_TEMPLATES['pyre-agent-reply'].plainText?.(reply)).toBe(pyreAgentReplyText(reply));
  expect(EMAIL_TEMPLATES['pyre-agent-email'].plainText?.(email)).toBe(pyreAgentEmailText(email));
});
