import { render } from '@react-email/components';
import { describe, expect, it } from 'vitest';
import { EMAIL_TEMPLATES } from '../registry';
import type { PyreAgentEmailProps } from '../types';
import { PyreAgentEmail } from './PyreAgentEmail';

// An email Pyre Agent wrote for a staff member: whose it is (and which
// routine, when one sent it) has to be plain, since it comes from a no-reply
// sender, and the agent's markdown has to read as formatting.

const base: PyreAgentEmailProps = {
  senderName: 'Wes',
  subject: 'Re-order list',
  bodyMd: '| Item | On hand |\n| --- | --- |\n| Towels | 38 |',
  agentUrl: 'https://example.test/admin/ask',
};

describe('PyreAgentEmail', () => {
  it('says who it is from and draws the markdown', async () => {
    const html = await render(<PyreAgentEmail {...base} />);
    expect(html).toContain('From Wes, via Pyre Agent');
    expect(html).toContain('<table');
    expect(html).toContain('Towels');
    expect(html).toContain('href="https://example.test/admin/ask"');
  });

  it('names the routine that sent it', async () => {
    const html = await render(<PyreAgentEmail {...base} routineTitle="Weekly re-order" />);
    expect(html).toContain('routine');
    expect(html).toContain('Weekly re-order');
  });

  it('tells a colleague whether they were given the conversation', async () => {
    const emailOnly = await render(<PyreAgentEmail {...base} replyReaches="both" />);
    expect(emailOnly).toContain('which you cannot see');
    expect(emailOnly).not.toContain('you can read all of it');
    const shared = await render(<PyreAgentEmail {...base} replyReaches="both" chatShared />);
    expect(shared).toContain('you can read all of it');
    expect(shared).not.toContain('which you cannot see');
  });

  it('is the body alone when asked for in plain text, and the layout otherwise', () => {
    const { plainText } = EMAIL_TEMPLATES['pyre-agent-email'];
    expect(plainText?.({ ...base, bodyMd: 'Towels are low.', plain: true })).toBe(
      'Towels are low.'
    );
    expect(plainText?.(base)).toBeNull();
  });
});
