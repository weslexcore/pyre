import type { ReactNode } from 'react';
import type { EmailBlockInput } from '@/lib/email/journeys/schema';
import type { SlotBlock } from '@/lib/email/templates/schema';
import { EmailLayout } from '../components/EmailLayout';
import { EmailBlocks } from './JourneyEmail';

// A coded email whose words now live in the database (lib/email/templates):
// its stored blocks, fields already filled, drawn by the same renderer as
// journey and newsletter emails. Two differences: links stay exactly as the
// send gave them (claim links, partner-tagged booking links), and a slot
// block draws the coded section it names (a booking card, a shift table).
// Not registered on its own: lib/email/templates/render builds it for the
// template being sent.

export interface TemplateEmailProps {
  preview: string;
  background: string;
  logo?: string;
  blocks: (EmailBlockInput | SlotBlock)[];
  /** Each slot the blocks name, already rendered from the send's props. */
  slots: Record<string, ReactNode>;
  /** The values held out of the Markdown as placeholders (lib/email/templates/markdown). */
  fills: readonly string[];
  unsubscribeUrl?: string;
}

export function TemplateEmail({
  preview,
  background,
  logo,
  blocks,
  slots,
  fills,
  unsubscribeUrl,
}: TemplateEmailProps) {
  return (
    <EmailLayout
      preview={preview}
      background={background}
      logo={logo}
      unsubscribeUrl={unsubscribeUrl}
    >
      <EmailBlocks
        blocks={blocks}
        campaign=""
        tagLinks={false}
        fills={fills}
        renderSlot={(name) => slots[name] ?? null}
      />
    </EmailLayout>
  );
}
