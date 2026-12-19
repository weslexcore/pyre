// The dashboard's writing field: a textarea that grows with what is typed,
// with its send button inside it at the bottom right, the way the Pyre Agent
// field has it. A host adds tools beside the send button (`end`: a lock that
// keeps a note to the admins) and at the bottom left (`start`: a file
// button). Shift notes and their replies, and card and goal comments, are all
// written in this one field.
//
// It sits on MentionTextarea, so typing @ offers `people` and markdown links
// keep their page picker; with no people it is a plain textarea.
//
// Three sizes: 'note' is a tall field for a piece of writing, 'comment' a
// shorter one, and 'line' a single line that grows (a reply). The first two
// keep a row at the bottom for the buttons; 'line' keeps room at the right.

import type { ComponentProps, ReactNode } from 'react';
import { SendIcon } from './ChatIcons';
import { IconTip } from './IconTip';
import { MentionTextarea } from './MentionTextarea';
import { compactInputClass } from './ui';

/** A quiet icon button inside the field; `on` is a toggle that is set. */
export const composerToolClass = (on = false) =>
  `rounded-lg border p-1.5 transition-colors disabled:opacity-40 ${
    on
      ? 'border-[var(--pyre-gold)]/60 text-[var(--pyre-gold)]'
      : 'border-transparent text-white/40 hover:text-white'
  }`;

const sendClass =
  'rounded-lg border border-[var(--pyre-gold)]/50 bg-[var(--pyre-gold)]/10 p-1.5 text-[var(--pyre-gold)] transition-colors hover:border-[var(--pyre-gold)] disabled:opacity-40';

const fieldClass = `${compactInputClass} block field-sizing-content w-full resize-none !rounded-xl`;

const ROOMY = 'px-3.5 py-3 pb-12 text-base leading-relaxed sm:text-sm';
const SIZES = {
  note: `min-h-40 ${ROOMY}`,
  comment: `min-h-24 ${ROOMY}`,
  line: 'max-h-40 min-h-[38px] leading-6',
} as const;

export type ComposerSize = keyof typeof SIZES;

type FieldProps = Omit<ComponentProps<typeof MentionTextarea>, 'className' | 'people'>;

export interface ComposerFieldProps extends FieldProps {
  /** Who may be @-mentioned; none draws a plain textarea. */
  people?: ComponentProps<typeof MentionTextarea>['people'];
  size?: ComposerSize;
  /** Tools at the bottom left (a file button). Not drawn on a 'line'. */
  start?: ReactNode;
  /** Tools and short status text just before the send button. */
  end?: ReactNode;
  send: {
    /** The button's name and tooltip ("Add note", "Reply", "Comment"). */
    label: string;
    disabled?: boolean;
    /** Something is still on its way (an upload): the arrow pulses. */
    busy?: boolean;
    /** Leave out inside a form: the button then submits it. */
    onClick?: () => void;
  };
}

export function ComposerField({
  people = [],
  size = 'note',
  start,
  end,
  send,
  rows,
  ...field
}: ComposerFieldProps) {
  const line = size === 'line';
  return (
    <div className="relative">
      <MentionTextarea
        {...field}
        rows={rows ?? (line ? 1 : size === 'note' ? 6 : 3)}
        people={people}
        className={`${fieldClass} ${SIZES[size]} ${line ? (end ? 'pr-20' : 'pr-12') : ''}`}
      />
      {start && !line && <div className="absolute bottom-1.5 left-1.5">{start}</div>}
      <div
        className={`absolute flex items-center gap-1 ${line ? 'right-1 bottom-1' : 'right-1.5 bottom-1.5'}`}
      >
        {end}
        <IconTip label={send.label}>
          <button
            type={send.onClick ? 'button' : 'submit'}
            aria-label={send.label}
            className={sendClass}
            disabled={send.disabled}
            onClick={send.onClick}
          >
            <SendIcon className={send.busy ? 'h-4 w-4 motion-safe:animate-pulse' : 'h-4 w-4'} />
          </button>
        </IconTip>
      </div>
    </div>
  );
}
