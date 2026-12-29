import { Button, Text } from '@react-email/components';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { button, COLORS, EmailLayout, text } from '../components/EmailLayout';
import type { PyreAgentReplyProps } from '../types';
import { markdownComponents } from './AdminMessage';

// Pyre Agent's answer to an email a staff member sent its own address
// (lib/pyre-agent/inbound-email). Sent from the agent's mailbox, threaded
// under their email, with Reply-To set to the thread's address, so replying
// carries the conversation on. Sent to the verified staff member who wrote in,
// with everyone else on their email copied. The body is the agent's markdown answer, drawn the same way
// an admin message is.

const muted = { ...text, color: COLORS.creme, opacity: 0.7, fontSize: '14px', lineHeight: '22px' };

export function PyreAgentReply({
  subject,
  bodyMd,
  pendingNote,
  sharedNote,
  conversationUrl,
}: PyreAgentReplyProps) {
  return (
    <EmailLayout preview={subject}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
        {bodyMd}
      </ReactMarkdown>
      {pendingNote ? <Text style={text}>{pendingNote}</Text> : null}
      {sharedNote ? <Text style={muted}>{sharedNote}</Text> : null}
      <Text style={muted}>
        Pyre Agent. Reply to this email to keep the conversation going
        {conversationUrl ? ', or pick it up in the dashboard' : ''}.
      </Text>
      {conversationUrl ? (
        <Button style={button} href={conversationUrl}>
          Open in Pyre Agent
        </Button>
      ) : null}
    </EmailLayout>
  );
}

PyreAgentReply.PreviewProps = {
  subject: 'Re: How many towels do we have?',
  bodyMd:
    'You have **38 towels** on hand, below the re-order level of 60.\n\nSee the [inventory page](https://integrations.pyresauna.com/admin/inventory).',
  pendingNote:
    '1 proposed change is waiting for you to apply in Pyre Agent: a re-order of 40 towels.',
  conversationUrl: 'https://integrations.pyresauna.com/admin/ask?c=example',
} satisfies PyreAgentReplyProps;

export default PyreAgentReply;
