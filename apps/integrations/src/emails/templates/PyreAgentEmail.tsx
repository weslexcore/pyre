import { PlainTextEmail } from '../components/PlainTextEmail';
import { pyreAgentEmailText } from '../pyre-agent-text';
import type { PyreAgentEmailProps } from '../types';

// An internal email Pyre Agent wrote for a staff member (the send_email tool):
// a shift-note digest, a re-order list, a heads-up to the team. Only ever sent
// to people on the staff roster (lib/pyre-agent/email.ts), with Reply-To set to
// the conversation it was sent from, the person it is from, or both. Sent as
// plain text (the registry's plainText); this draws it for previews.

export function PyreAgentEmail(props: PyreAgentEmailProps) {
  return <PlainTextEmail text={pyreAgentEmailText(props)} />;
}

PyreAgentEmail.PreviewProps = {
  senderName: 'Wes',
  subject: 'Inventory to re-order — week of Nov 30',
  bodyMd:
    "Four items are at or below their re-order level.\n\n| Item | On hand | Re-order at | Vendor |\n| --- | --- | --- | --- |\n| Towels | 38 | 60 | Uline |\n| Eucalyptus oil | 1 | 2 | Amazon |\n| Earplugs | 40 | 100 | Amazon |\n| Pool shock | 2 | 4 | Leslie's |\n\nSee the full list on the [inventory page](https://integrations.pyresauna.com/admin/inventory).",
  routineTitle: 'Weekly re-order list',
  replyReaches: 'agent',
  conversationUrl: 'https://integrations.pyresauna.com/admin/ask?c=example',
} satisfies PyreAgentEmailProps;

export default PyreAgentEmail;
