import { PlainTextEmail } from '../components/PlainTextEmail';
import { pyreAgentReplyText } from '../pyre-agent-text';
import type { PyreAgentReplyProps } from '../types';

// Pyre Agent's answer to an email a staff member sent its own address
// (lib/pyre-agent/inbound-email). Sent from the agent's mailbox, threaded under
// their email, with Reply-To set to the thread's address, so replying carries
// the conversation on. Sent to the verified staff member who wrote in, with
// everyone else on their email copied. Sent as plain text (the registry's
// plainText); this draws it for previews.

export function PyreAgentReply(props: PyreAgentReplyProps) {
  return <PlainTextEmail text={pyreAgentReplyText(props)} />;
}

PyreAgentReply.PreviewProps = {
  subject: 'Re: How many towels do we have?',
  bodyMd:
    'You have **38 towels** on hand, below the re-order level of 60.\n\nSee the [inventory page](https://integrations.pyresauna.com/admin/inventory).',
  pendingNote: '1 proposed change is waiting to be applied in Pyre Agent.',
  conversationUrl: 'https://integrations.pyresauna.com/admin/ask?c=example',
} satisfies PyreAgentReplyProps;

export default PyreAgentReply;
