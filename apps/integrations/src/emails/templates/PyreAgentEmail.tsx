import { Button, Text } from '@react-email/components';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { button, COLORS, EmailLayout, heading, text } from '../components/EmailLayout';
import type { PyreAgentEmailProps } from '../types';
import { markdownComponents } from './AdminMessage';

// An internal email Pyre Agent wrote for a staff member (the send_email tool):
// a shift-note digest, a re-order list, a heads-up to the team. Only ever
// sent to people on the staff roster (lib/pyre-agent/email.ts), with
// Reply-To set to the conversation it was sent from, the person it is from, or
// both (lib/pyre-agent/email.ts). The body is markdown, drawn the same way an admin
// message is.

const muted = { ...text, color: COLORS.creme, opacity: 0.7, fontSize: '14px', lineHeight: '22px' };

export function PyreAgentEmail({
  senderName,
  subject,
  bodyMd,
  routineTitle,
  replyReaches = 'sender',
  chatShared = false,
  agentUrl,
}: PyreAgentEmailProps) {
  return (
    <EmailLayout preview={`${senderName}: ${subject}`}>
      <Text style={heading}>{subject}</Text>
      <Text style={muted}>
        {routineTitle
          ? `From ${senderName}'s Pyre Agent routine "${routineTitle}"`
          : `From ${senderName}, via Pyre Agent`}
      </Text>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
        {bodyMd}
      </ReactMarkdown>
      <Text style={muted}>
        {replyReaches === 'sender'
          ? `Written by Pyre Agent. Reply to this email to reach ${senderName}.`
          : replyReaches === 'both'
            ? `Written by Pyre Agent. Reply to this email to reach Pyre Agent and ${senderName}. Your reply is added to the conversation it came from${chatShared ? '' : ', which you cannot see'}.`
            : 'Written by Pyre Agent. Reply to this email to carry on the conversation.'}
      </Text>
      {chatShared ? (
        <Text style={muted}>
          {`${senderName} shared that conversation with you: you can read all of it in Pyre Agent.`}
        </Text>
      ) : null}
      <Button style={button} href={agentUrl}>
        {chatShared ? 'Open the conversation' : 'Open Pyre Agent'}
      </Button>
    </EmailLayout>
  );
}

PyreAgentEmail.PreviewProps = {
  senderName: 'Wes',
  subject: 'Inventory to re-order — week of Nov 30',
  bodyMd:
    "Four items are at or below their re-order level.\n\n| Item | On hand | Re-order at | Vendor |\n| --- | --- | --- | --- |\n| Towels | 38 | 60 | Uline |\n| Eucalyptus oil | 1 | 2 | Amazon |\n| Earplugs | 40 | 100 | Amazon |\n| Pool shock | 2 | 4 | Leslie's |\n\nSee the full list on the [inventory page](https://integrations.pyresauna.com/admin/inventory).",
  routineTitle: 'Weekly re-order list',
  agentUrl: 'https://integrations.pyresauna.com/admin/ask',
} satisfies PyreAgentEmailProps;

export default PyreAgentEmail;
