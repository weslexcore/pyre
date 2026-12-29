import { render } from '@react-email/components';
import { describe, expect, it } from 'vitest';
import { EMAIL_TEMPLATES } from '../registry';
import type { PyreAgentReplyProps } from '../types';
import { PyreAgentReply } from './PyreAgentReply';

// Pyre Agent's answer to an email: the agent's markdown as formatting, what
// is waiting to be applied, and the way back into the conversation.

const base: PyreAgentReplyProps = {
  subject: 'Re: Towels',
  bodyMd: 'You have **38 towels**.\n\n| Item | On hand |\n| --- | --- |\n| Towels | 38 |',
  conversationUrl: 'https://example.test/admin/ask?c=s1',
};

describe('PyreAgentReply', () => {
  it('draws the answer and links to the conversation', async () => {
    const html = await render(<PyreAgentReply {...base} />);
    expect(html).toContain('<strong>38 towels</strong>');
    expect(html).toContain('<table');
    expect(html).toContain('href="https://example.test/admin/ask?c=s1"');
    expect(html).toContain('Reply to this email');
  });

  it('says what is waiting to be applied, when anything is', async () => {
    const html = await render(
      <PyreAgentReply {...base} pendingNote="1 proposed change is waiting" />
    );
    expect(html).toContain('1 proposed change is waiting');
  });

  it('says who can read the whole conversation, when it is shared', async () => {
    const html = await render(<PyreAgentReply {...base} sharedNote="Shared with Sam Staff." />);
    expect(html).toContain('Shared with Sam Staff.');
  });

  it('has no link for someone who cannot open the conversation', async () => {
    const html = await render(<PyreAgentReply {...base} conversationUrl={undefined} />);
    expect(html).not.toContain('Open in Pyre Agent');
    expect(html).toContain('Reply to this email');
  });

  it('keeps the subject it was given', () => {
    expect(EMAIL_TEMPLATES['pyre-agent-reply'].subject(base)).toBe('Re: Towels');
  });
});
