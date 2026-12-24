// The email body editor for one journey step: subject, inbox preview line,
// background, and an ordered list of blocks. Each text input has the same menu
// of variables (VariableField). The coded
// emails moved into the database (/admin/email-templates) use it too, with
// their own fields, their slots (coded sections that can be moved but not
// written), and links left untagged.

import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { TrashIcon } from '@/components/admin/ChatIcons';
import { IconTip } from '@/components/admin/IconTip';
import { iconButtonClass } from '@/components/admin/ui';
import { isTaggedHost, journeyLink, journeyLinkContent } from '@/emails/components/utm';
import { uploadEmailImage } from '@/lib/client/emailMedia';
import { isHtml } from '@/lib/email/custom-html';
import {
  EVENT_FIELD_KEYS,
  EVENT_FIELDS,
  MERGE_FIELD_KEYS,
  MERGE_FIELDS,
} from '@/lib/email/journeys/merge-fields';
import {
  type BlockContent,
  BUTTON_COLOR_KEYS,
  BUTTON_COLORS,
  BUTTON_STYLE_LABELS,
  BUTTON_STYLES,
  type ButtonColor,
  type ButtonStyle,
  EMAIL_BACKGROUNDS,
  type EmailBackgroundPreset,
  type EmailBlock,
  type EmailBlockType,
  type EventBlock,
  isBackgroundPreset,
  TEXT_ALIGNS,
  type TextAlign,
} from '@/lib/email/journeys/schema';
import { isPlain, plainEventBlock } from '@/lib/email/plain-text';
import type { SlotBlock } from '@/lib/email/templates/schema';
import { EventSource } from './EventFields';
import { Field, FieldLabel } from './Field';
import { FormatPicker } from './FormatPicker';
import {
  BLOCK_LABELS,
  buttonClass,
  compactInputClass,
  compactSelectClass,
  newBlock,
} from './journeyUi';
import { DragHandle, SortableList } from './Sortable';
import { type Variable, VariableField, type VariableGroup } from './VariableField';

/** A block the editor holds: an email block, or a template's slot. */
type EditorBlock = EmailBlock | SlotBlock;

/** What the editor edits: a journey step's or newsletter's content, or a template's words. */
interface EditableContent {
  subject: string;
  preview: string;
  background: string;
  logo?: string;
  format?: 'plain' | 'html';
  html?: string;
  blocks: EditorBlock[];
}

export interface EditorMergeField {
  key: string;
  label: string;
  sample?: string;
}

export interface EditorSlot {
  name: string;
  label: string;
  description: string;
  required: boolean;
}

const JOURNEY_MERGE_FIELDS: EditorMergeField[] = MERGE_FIELD_KEYS.map((key) => ({
  key,
  label: MERGE_FIELDS[key].label,
  sample: MERGE_FIELDS[key].sample,
}));

const EVENT_NOTE_SEND =
  'Checked against Momence again when this sends. It will not send if the event was cancelled or has started.';

const TIPS = {
  subject:
    'The first thing people see in their inbox. Keep it short and specific; merge fields like {{firstName|friend}} work here too.',
  background:
    'The photo behind the email header: one of the Pyre photos in the brand style, or upload your own (JPG, PNG or GIF; big photos are shrunk to fit). A wide photo works best.',
  logo: 'The logo at the top of the email, linked to pyresauna.com. Upload your own (a PNG with a see-through background works best on the dark header), or leave it off.',
  preview:
    'The grey line most inboxes show after the subject. Use it to add the hook the subject leaves out. Leave empty to let the inbox pick text from the email.',
  body: 'The email is built from blocks, top to bottom. Drag a block by its handle to move it. Text supports Markdown: **bold**, *italic*, [link text](https://...), ## headings, - bullet lists, 1. numbered lists and > quotes. For a table, write a | Day | Price | line, a | --- | --- | line, then one line per row. Plain links are tracked automatically.',
  plain:
    'Sent exactly as typed, with no formatting: symbols like ** and # stay as they are. Write links out in full, like https://pyresauna.com/events; ours are tagged for the campaign.',
  html: 'The whole email as HTML. Put styles inline, since many inboxes drop stylesheets, and give images a full https address. Scripts and forms are not allowed. Links to our site and Momence are tagged automatically.',
} as const;

/** What becomes of a custom HTML email's fields if its event changes. */
const HTML_EVENT_NOTES = {
  newsletter: EVENT_NOTE_SEND,
  journey:
    "Checked against Momence each time this sends. Once the event starts or is cancelled, its variables use their fallback, and without one the email isn't sent.",
  template: 'Leave this empty to have the event picked each time the template is used.',
} as const;

/** Said above a person's variables, for each kind of email that has event blocks. */
const PERSON_NOTES = {
  newsletter: 'The words after the bar are used for people with no name on file.',
  journey:
    'Add a fallback after a bar, like {{creditsLeft|a few}}, for people with no value. Without one, they skip this email.',
  template: 'The words after the bar are used for people with no name on file.',
} as const;

const EVENT_VARIABLES: Variable[] = EVENT_FIELD_KEYS.map((key) => {
  const field: { label: string; help?: string; sample: string; example?: string } =
    EVENT_FIELDS[key];
  return {
    token: `{{${key}}}`,
    label: field.label,
    help: field.help,
    // Its sample is a sentence about itself, which the help already says.
    example: key === 'eventDescription' ? undefined : (field.example ?? field.sample) || undefined,
  };
});

/** The same variables for every input; only what the event ones say differs inside an event block. */
type VariablesFor = (where?: { inEvent?: boolean }) => readonly VariableGroup[];

/** What the footer adds to an email with no layout of its own. */
const FOOTER_NOTE = 'The Pyre address and an unsubscribe link are added at the end.';

const BACKGROUND_LABELS: Record<EmailBackgroundPreset, string> = {
  trees: 'Trees',
  clouds: 'Clouds',
  lamps: 'Lamps',
};

const BLOCK_HINTS: Record<EmailBlockType, string> = {
  heading: 'A large line of text to open the email or a section.',
  paragraph: 'Body text in Markdown. A blank line starts a new paragraph.',
  list: 'Bullet points, one per line.',
  button: 'A tappable button or text link.',
  divider: 'A thin line between sections, in one of the brand colors.',
  image: 'A picture, optionally linked.',
  event:
    'An event from Momence: its picture, title, date, description and a button to book. Pick one, or have the next few with a tag brought in each time it sends.',
  signoff: 'A line of text.',
};

/** Where an event block can go, and what becomes of it if the event changes. */
const EVENT_NOTES = {
  newsletter: EVENT_NOTE_SEND,
  journey:
    'Checked against Momence each time this sends. Once the event starts or is cancelled, the email goes out without this block.',
  template: 'Leave this empty to have the event picked each time the template is used.',
} as const;

const textareaClass = `${compactInputClass} w-full font-sans leading-relaxed`;

export function BlockEditor<C extends EditableContent>({
  content,
  onChange,
  campaign,
  stepKey,
  logoPicker = false,
  formatPicker = false,
  mergeFields = JOURNEY_MERGE_FIELDS,
  mergeTip,
  slots = [],
  trackLinks = true,
  autoBackground,
  events,
}: {
  content: C;
  onChange: (next: C) => void;
  /** utm_campaign the links will carry. */
  campaign: string;
  stepKey: string;
  /** Offer a choice of header logo (journey and newsletter emails). */
  logoPicker?: boolean;
  /** Offer plain text and custom HTML (journey and newsletter emails, and templates for them). */
  formatPicker?: boolean;
  /** The fields the menus offer for each person; the journey merge fields unless given. */
  mergeFields?: readonly EditorMergeField[];
  /** How those fields work, said above them. */
  mergeTip?: string;
  /** Coded sections this email can place (template emails). */
  slots?: readonly EditorSlot[];
  /** Links are tagged for attribution (journeys, newsletters); templates keep theirs as given. */
  trackLinks?: boolean;
  /** Offer "set by the email" as the background, described by this. */
  autoBackground?: string;
  /** Offer event blocks, for this kind of email. The coded emails don't have them. */
  events?: keyof typeof EVENT_NOTES;
}) {
  const plain = isPlain(content);
  const html = isHtml(content);
  const designed = !plain && !html;
  const hasEvent = content.blocks.some((b) => b.type === 'event');
  const tracked = (label: string, url: string) =>
    trackLinks ? (
      <TrackedLink url={url} label={label} campaign={campaign} stepKey={stepKey} />
    ) : null;
  const slotMeta = (name: string) => slots.find((s) => s.name === name);
  const blockLabel = (block: EditorBlock) =>
    block.type === 'slot' ? (slotMeta(block.name)?.label ?? block.name) : BLOCK_LABELS[block.type];
  const placedSlots = new Set(content.blocks.flatMap((b) => (b.type === 'slot' ? [b.name] : [])));

  const person: Variable[] = mergeFields.map(({ key, label, sample }) => ({
    // Anyone can be missing a name, so it starts with something to say instead.
    token: events && key === 'firstName' ? '{{firstName|there}}' : `{{${key}}}`,
    label,
    example: sample,
  }));
  const variablesFor: VariablesFor = ({ inEvent = false } = {}) => [
    {
      title: events ? 'About the person' : 'From this email',
      note: mergeTip ?? (events && PERSON_NOTES[events]),
      variables: person,
    },
    ...(events
      ? [
          {
            title: 'About the event',
            note: inEvent
              ? "Filled in from this block's event, or from each one it brings in."
              : hasEvent
                ? `Filled in from the ${html ? 'event picked under the HTML' : 'first event in the email'}.`
                : `To fill these in, ${html ? 'pick an event under the HTML' : 'add an Event block to the email'}.`,
            variables: EVENT_VARIABLES,
          },
        ]
      : []),
  ];

  // Blocks have no id of their own; drag-and-drop needs one that follows a
  // block when it moves. Kept alongside the list, position for position.
  const blockIds = useRef<string[]>([]);
  const nextId = useRef(0);
  while (blockIds.current.length < content.blocks.length) {
    nextId.current += 1;
    blockIds.current.push(`block-${nextId.current}`);
  }
  blockIds.current.length = content.blocks.length;

  const setBlocks = (blocks: EditorBlock[]) => onChange({ ...content, blocks } as C);
  const updateBlock = (index: number, block: EditorBlock) =>
    setBlocks(content.blocks.map((b, i) => (i === index ? block : b)));
  const removeBlock = (index: number) => {
    blockIds.current.splice(index, 1);
    setBlocks(content.blocks.filter((_, j) => j !== index));
  };
  const items = content.blocks.map((block, i) => ({ id: blockIds.current[i], block }));

  return (
    <div className="flex flex-col gap-4">
      {formatPicker && (
        <FormatPicker
          // Only journey and newsletter content is offered a format, never a template's slots.
          content={content as unknown as BlockContent}
          onChange={(next) => onChange(next as unknown as C)}
        />
      )}
      <div className={designed ? 'grid gap-4 sm:grid-cols-[1fr_10rem]' : ''}>
        <VariableField
          label="Subject line"
          tip={TIPS.subject}
          size="large"
          value={content.subject}
          onChange={(subject) => onChange({ ...content, subject } as C)}
          groups={variablesFor()}
        >
          {(props) => (
            <input
              className={`${compactInputClass} w-full`}
              placeholder="e.g. How was your first session, {{firstName|friend}}?"
              {...props}
            />
          )}
        </VariableField>
        {designed && (
          <Field label="Background" tip={TIPS.background}>
            <BackgroundPicker
              value={content.background}
              autoBackground={autoBackground}
              onChange={(background) => onChange({ ...content, background } as C)}
            />
          </Field>
        )}
      </div>
      {logoPicker && designed && (
        <Field label="Logo" tip={TIPS.logo}>
          <LogoPicker
            value={content.logo ?? 'pyre'}
            onChange={(logo) => onChange({ ...content, logo } as C)}
          />
        </Field>
      )}
      {!plain && (
        <VariableField
          label="Inbox preview line"
          tip={TIPS.preview}
          size="large"
          value={content.preview}
          onChange={(preview) => onChange({ ...content, preview } as C)}
          groups={variablesFor()}
        >
          {(props) => (
            <input
              className={`${compactInputClass} w-full`}
              placeholder="The grey text after the subject in most inboxes"
              {...props}
            />
          )}
        </VariableField>
      )}

      {html && (
        <HtmlField
          value={content.html ?? ''}
          onChange={(next) => onChange({ ...content, html: next } as C)}
          groups={variablesFor()}
        />
      )}
      {html && events && (
        <HtmlEvent
          block={content.blocks.find((b) => b.type === 'event')}
          note={HTML_EVENT_NOTES[events]}
          onChange={(block) => {
            const index = content.blocks.findIndex((b) => b.type === 'event');
            if (block === null) removeBlock(index);
            else if (index < 0) setBlocks([...content.blocks, block]);
            else updateBlock(index, block);
          }}
        />
      )}
      {!html && (
        <>
          <div>
            <FieldLabel label="Email body" tip={plain ? TIPS.plain : TIPS.body} />
            {plain && <p className="-mt-0.5 mb-1.5 text-xs text-white/45">{FOOTER_NOTE}</p>}
            {content.blocks.length === 0 && (
              <p className="rounded border border-dashed border-white/15 p-4 text-sm text-white/50">
                {plain
                  ? 'Empty. Add some text below.'
                  : 'Empty. Add a heading, some text and a button below.'}
              </p>
            )}
            <SortableList
              items={items}
              getId={(item) => item.id}
              getLabel={(item) => blockLabel(item.block)}
              onReorder={(next) => {
                blockIds.current = next.map((item) => item.id);
                setBlocks(next.map((item) => item.block));
              }}
              className="flex flex-col gap-2"
            >
              {(item, i, drag) => (
                <div
                  className={`rounded border border-white/10 p-2 ${drag.isDragging ? 'bg-[var(--pyre-black)]' : 'bg-white/[0.03]'}`}
                >
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1">
                      <DragHandle drag={drag} label={blockLabel(item.block)} />
                      <span className="text-xs font-medium text-white/70">
                        {blockLabel(item.block)}
                      </span>
                    </span>
                    {item.block.type === 'slot' && slotMeta(item.block.name)?.required ? (
                      <span className="text-[11px] text-white/40">Can be moved, not removed</span>
                    ) : (
                      <IconTip label="Remove">
                        <button
                          type="button"
                          className={`${iconButtonClass} hover:!border-[var(--pyre-red)]/60 hover:!text-[var(--pyre-red)]`}
                          aria-label={`Remove ${blockLabel(item.block)}`}
                          onClick={() => removeBlock(i)}
                        >
                          <TrashIcon />
                        </button>
                      </IconTip>
                    )}
                  </div>
                  {item.block.type === 'slot' ? (
                    <p className="rounded border border-dashed border-white/15 px-2 py-1.5 text-xs text-white/50">
                      {slotMeta(item.block.name)?.description ??
                        'A section this email no longer has: remove it.'}{' '}
                      Drawn from the email's own data; its words are not edited here.
                    </p>
                  ) : (
                    <BlockFields
                      block={item.block}
                      onChange={(b) => updateBlock(i, b)}
                      variablesFor={variablesFor}
                      tracked={tracked}
                      eventNote={events ? EVENT_NOTES[events] : ''}
                      plain={plain}
                    />
                  )}
                </div>
              )}
            </SortableList>
          </div>

          <div>
            <p className="mb-1.5 text-xs text-white/50">Add to the email</p>
            <div className="flex flex-wrap gap-1">
              {(Object.keys(BLOCK_LABELS) as EmailBlockType[])
                .filter((type) => type !== 'signoff' && (type !== 'event' || events))
                .filter((type) => !plain || type === 'paragraph' || type === 'event')
                .map((type) => (
                  <button
                    key={type}
                    type="button"
                    className={buttonClass}
                    title={BLOCK_HINTS[type]}
                    onClick={() => {
                      const block = newBlock(type);
                      setBlocks([
                        ...content.blocks,
                        plain && block.type === 'event' ? plainEventBlock(block) : block,
                      ]);
                    }}
                  >
                    + {BLOCK_LABELS[type]}
                  </button>
                ))}
              {slots
                .filter((slot) => !placedSlots.has(slot.name))
                .map((slot) => (
                  <button
                    key={slot.name}
                    type="button"
                    className={buttonClass}
                    title={slot.description}
                    onClick={() =>
                      setBlocks([...content.blocks, { type: 'slot', name: slot.name }])
                    }
                  >
                    + {slot.label}
                  </button>
                ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

/** The email's own HTML, with a way to put an uploaded picture where the cursor is. */
function HtmlField({
  value,
  onChange,
  groups,
}: {
  value: string;
  onChange: (html: string) => void;
  groups: readonly VariableGroup[];
}) {
  const box = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  const addImage = (url: string) => {
    const at = box.current?.selectionStart ?? value.length;
    const image = `<img src="${url}" alt="" style="display:block;max-width:100%">`;
    onChange(value.slice(0, at) + image + value.slice(at));
  };
  return (
    <div>
      <VariableField
        label="HTML"
        tip={TIPS.html}
        size="large"
        value={value}
        onChange={onChange}
        groups={groups}
        inputRef={box}
      >
        {(props) => (
          <textarea
            rows={24}
            spellCheck={false}
            className={`${compactInputClass} mb-1.5 w-full resize-y font-mono text-xs leading-relaxed`}
            {...props}
          />
        )}
      </VariableField>
      <p className="mb-1.5 text-xs text-white/45">{FOOTER_NOTE}</p>
      <UploadButton label="Insert a picture" onUploaded={addImage} />
    </div>
  );
}

/** The event a custom HTML email's fields are about: kept as a block, which HTML never shows. */
function HtmlEvent({
  block,
  note,
  onChange,
}: {
  block: EventBlock | undefined;
  note: string;
  /** Null takes it off. */
  onChange: (block: EventBlock | null) => void;
}) {
  if (!block) {
    return (
      <div>
        <button
          type="button"
          className={buttonClass}
          onClick={() => {
            const added = newBlock('event');
            if (added.type === 'event') onChange(added);
          }}
        >
          + Event
        </button>
        <p className="mt-1 text-xs text-white/45">
          Pick one to use its title, date, link and more in the HTML.
        </p>
      </div>
    );
  }
  return (
    <div className="rounded border border-white/10 bg-white/[0.03] p-2">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-white/70">Event</span>
        <IconTip label="Remove">
          <button
            type="button"
            className={`${iconButtonClass} hover:!border-[var(--pyre-red)]/60 hover:!text-[var(--pyre-red)]`}
            aria-label="Remove Event"
            onClick={() => onChange(null)}
          >
            <TrashIcon />
          </button>
        </IconTip>
      </div>
      <EventSource block={block} note={note} onChange={onChange} />
      <p className="mt-2 text-xs text-white/45">
        Nothing shows by itself: put its variables in the HTML. With several events, the first is
        used.
      </p>
    </div>
  );
}

function BlockFields({
  block,
  onChange,
  variablesFor,
  tracked,
  eventNote,
  plain,
}: {
  block: EmailBlock;
  onChange: (b: EmailBlock) => void;
  variablesFor: VariablesFor;
  tracked: (label: string, url: string) => ReactNode;
  eventNote: string;
  /** A plain text email: nothing about how it looks. */
  plain: boolean;
}) {
  // Names the color radio group per block.
  const id = useId();
  switch (block.type) {
    case 'heading':
      return (
        <div className="flex flex-col gap-1.5">
          <VariableField
            label="Heading"
            hideLabel
            value={block.text}
            onChange={(text) => onChange({ ...block, text })}
            groups={variablesFor()}
          >
            {(props) => <input className={`${compactInputClass} w-full`} {...props} />}
          </VariableField>
          <AlignPicker value={block.align} onChange={(align) => onChange({ ...block, align })} />
        </div>
      );
    case 'signoff':
      return (
        <VariableField
          label="Text"
          hideLabel
          value={block.text}
          onChange={(text) => onChange({ ...block, text })}
          groups={variablesFor()}
        >
          {(props) => <input className={`${compactInputClass} w-full`} {...props} />}
        </VariableField>
      );
    case 'paragraph':
      return (
        <div className="flex flex-col gap-1.5">
          <VariableField
            label="Text"
            hideLabel
            value={block.text}
            onChange={(text) => onChange({ ...block, text })}
            groups={variablesFor()}
          >
            {(props) => (
              <textarea
                rows={Math.min(
                  plain ? 24 : 12,
                  Math.max(plain ? 10 : 3, block.text.split('\n').length + 1)
                )}
                className={textareaClass}
                placeholder={
                  plain
                    ? 'Write the email as you would type it.'
                    : 'Write the paragraph. A blank line starts a new one.'
                }
                {...props}
              />
            )}
          </VariableField>
          {!plain && (
            <AlignPicker value={block.align} onChange={(align) => onChange({ ...block, align })} />
          )}
        </div>
      );
    case 'list':
      return (
        <VariableField
          label="Bullet points"
          hideLabel
          value={block.items.join('\n')}
          onChange={(text) => onChange({ ...block, items: text.split('\n') })}
          groups={variablesFor()}
        >
          {(props) => (
            <textarea
              rows={Math.min(10, Math.max(3, block.items.length + 1))}
              className={textareaClass}
              placeholder="One bullet per line"
              {...props}
            />
          )}
        </VariableField>
      );
    case 'button':
      return (
        <div className="grid gap-2 sm:grid-cols-2">
          <VariableField
            label="Button text"
            value={block.label}
            onChange={(label) => onChange({ ...block, label })}
            groups={variablesFor()}
          >
            {(props) => (
              <input
                className={`${compactInputClass} w-full`}
                placeholder="e.g. Book a session"
                {...props}
              />
            )}
          </VariableField>
          <VariableField
            label="Links to"
            value={block.url}
            onChange={(url) => onChange({ ...block, url })}
            groups={variablesFor()}
          >
            {(props) => (
              <input
                className={`${compactInputClass} w-full font-mono text-xs`}
                placeholder="https://pyresauna.com/..."
                {...props}
              />
            )}
          </VariableField>
          <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
            <select
              className={compactSelectClass}
              value={block.style}
              aria-label="Button style"
              onChange={(e) => onChange({ ...block, style: e.target.value as ButtonStyle })}
            >
              {BUTTON_STYLES.map((style) => (
                <option key={style} value={style}>
                  {BUTTON_STYLE_LABELS[style]}
                </option>
              ))}
            </select>
            <ColorSwatches
              legend="Button color"
              name={`button-color-${id}`}
              value={block.color}
              onChange={(color) => onChange({ ...block, color })}
            />
            {block.style !== 'link' && (
              <label className="flex items-center gap-1.5 text-xs text-white/60">
                <input
                  type="checkbox"
                  checked={block.fullWidth}
                  onChange={(e) => onChange({ ...block, fullWidth: e.target.checked })}
                />
                Full width
              </label>
            )}
          </div>
          <div className="sm:col-span-2">{tracked(block.label, block.url)}</div>
        </div>
      );
    case 'image':
      return (
        <div className="grid gap-2 sm:grid-cols-3">
          <VariableField
            label="Image address"
            className="sm:col-span-2"
            value={block.src}
            onChange={(src) => onChange({ ...block, src })}
            groups={variablesFor()}
          >
            {(props) => (
              <div className="flex gap-1.5">
                <input
                  className={`${compactInputClass} min-w-0 flex-1 font-mono text-xs`}
                  placeholder="https://... or upload a photo"
                  {...props}
                />
                <UploadButton label="Upload" onUploaded={(src) => onChange({ ...block, src })} />
              </div>
            )}
          </VariableField>
          <VariableField
            label="Description (for screen readers)"
            value={block.alt}
            onChange={(alt) => onChange({ ...block, alt })}
            groups={variablesFor()}
          >
            {(props) => (
              <input
                className={`${compactInputClass} w-full`}
                placeholder="e.g. The sauna at sunset"
                {...props}
              />
            )}
          </VariableField>
          <VariableField
            label="Links to (optional)"
            className="sm:col-span-3"
            value={block.href ?? ''}
            onChange={(href) => onChange({ ...block, ...(href ? { href } : { href: undefined }) })}
            groups={variablesFor()}
          >
            {(props) => (
              <input
                className={`${compactInputClass} w-full font-mono text-xs`}
                placeholder="https://..."
                {...props}
              />
            )}
          </VariableField>
          {block.href && (
            <div className="sm:col-span-3">{tracked(block.alt || 'image', block.href)}</div>
          )}
        </div>
      );
    case 'event':
      return (
        <div className="flex flex-col gap-2">
          <EventSource block={block} note={eventNote} onChange={onChange} />
          {!plain && (
            <label className="flex items-center gap-1.5 text-xs text-white/60">
              <input
                type="checkbox"
                checked={block.image}
                onChange={(e) => onChange({ ...block, image: e.target.checked })}
              />
              Show the event's picture
            </label>
          )}
          <VariableField
            label="Title"
            value={block.title}
            onChange={(title) => onChange({ ...block, title })}
            groups={variablesFor({ inEvent: true })}
          >
            {(props) => (
              <input
                className={`${compactInputClass} w-full`}
                placeholder="Leave empty for no title"
                {...props}
              />
            )}
          </VariableField>
          <VariableField
            label="Text"
            value={block.text}
            onChange={(text) => onChange({ ...block, text })}
            groups={variablesFor({ inEvent: true })}
          >
            {(props) => (
              <textarea
                rows={Math.min(12, Math.max(3, block.text.split('\n').length + 1))}
                className={textareaClass}
                {...props}
              />
            )}
          </VariableField>
          <div className="flex flex-wrap items-end gap-2">
            <VariableField
              label={
                plain ? "Words before the event's link" : "Button text (opens the event's page)"
              }
              className="min-w-0 flex-1"
              value={block.buttonLabel}
              onChange={(buttonLabel) => onChange({ ...block, buttonLabel })}
              groups={variablesFor({ inEvent: true })}
            >
              {(props) => (
                <input
                  className={`${compactInputClass} w-full`}
                  placeholder={plain ? 'Leave empty for no link' : 'Leave empty for no button'}
                  {...props}
                />
              )}
            </VariableField>
            {!plain && (
              <ColorSwatches
                legend="Button color"
                name={`event-color-${id}`}
                value={block.buttonColor}
                onChange={(buttonColor) => onChange({ ...block, buttonColor })}
              />
            )}
          </div>
        </div>
      );
    case 'divider':
      return (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-white/60">Line color</span>
          <ColorSwatches
            legend="Divider color"
            name={`divider-color-${id}`}
            value={block.color ?? 'sky'}
            onChange={(color) => onChange({ ...block, color })}
          />
        </div>
      );
  }
}

/**
 * A button that uploads one photo for the email (/api/admin/email-media)
 * and hands back its address. Errors show under it.
 */
function UploadButton({ label, onUploaded }: { label: string; onUploaded: (url: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The rest of the editor stays usable while a photo uploads. The callback
  // from the render the upload started in would put the email back as it was
  // then, undoing whatever was typed since; the newest one keeps it.
  const latestOnUploaded = useRef(onUploaded);
  useLayoutEffect(() => {
    latestOnUploaded.current = onUploaded;
  });
  // The newest callback is only the newest while this button is on the page.
  // Once it is gone (another logo was picked, the block was removed) the ref
  // stops being updated, and an upload finishing then would write the email
  // back as it was when the button left. So a finished upload counts only if
  // its button is still here and no later upload has replaced it.
  const mounted = useRef(false);
  const latestUpload = useRef(0);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const upload = async (file: File | undefined) => {
    if (!file) return;
    const thisUpload = ++latestUpload.current;
    const current = () => mounted.current && latestUpload.current === thisUpload;
    setBusy(true);
    setError(null);
    try {
      const url = await uploadEmailImage(file);
      if (current()) latestOnUploaded.current(url);
    } catch (e) {
      if (current()) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (current()) {
        setBusy(false);
        if (input.current) input.current.value = '';
      }
    }
  };

  return (
    <span className="flex flex-col gap-1">
      <button
        type="button"
        className={buttonClass}
        disabled={busy}
        onClick={() => input.current?.click()}
      >
        {busy ? 'Uploading...' : label}
      </button>
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/gif"
        className="hidden"
        aria-label={label}
        onChange={(e) => void upload(e.target.files?.[0])}
      />
      {error && (
        <span role="alert" className="text-xs text-[var(--pyre-red)]">
          {error}
        </span>
      )}
    </span>
  );
}

/** One of the Pyre photos, or an uploaded one with a thumbnail and a way to replace it. */
function BackgroundPicker({
  value,
  onChange,
  autoBackground,
}: {
  value: string;
  onChange: (background: string) => void;
  /** Offer "set by the email" (stored as "auto"), described by this. */
  autoBackground?: string;
}) {
  const auto = value === 'auto';
  const preset = isBackgroundPreset(value);
  const [choosingOwn, setChoosingOwn] = useState(false);
  const own = (!preset && !auto) || choosingOwn;
  return (
    <div className="flex flex-col gap-1.5">
      <select
        className={`${compactSelectClass} w-full`}
        aria-label="Background"
        value={own ? 'own' : value}
        title={auto ? autoBackground : undefined}
        onChange={(e) => {
          if (e.target.value === 'own') {
            setChoosingOwn(true);
          } else {
            setChoosingOwn(false);
            onChange(e.target.value);
          }
        }}
      >
        {(autoBackground || auto) && <option value="auto">Set by the email</option>}
        {EMAIL_BACKGROUNDS.map((bg) => (
          <option key={bg} value={bg}>
            {BACKGROUND_LABELS[bg]}
          </option>
        ))}
        <option value="own">Your own photo</option>
      </select>
      {own && (
        <div className="flex items-center gap-2">
          {!preset && !auto && (
            <img
              src={value}
              alt="Your background"
              className="h-10 w-16 shrink-0 rounded border border-white/10 object-cover"
            />
          )}
          <UploadButton
            label={preset ? 'Upload a photo' : 'Replace'}
            onUploaded={(url) => {
              setChoosingOwn(false);
              onChange(url);
            }}
          />
        </div>
      )}
    </div>
  );
}

/** The brand colors as round swatches, one to pick (buttons and dividers). */
function ColorSwatches({
  legend,
  name,
  value,
  onChange,
}: {
  legend: string;
  name: string;
  value: ButtonColor;
  onChange: (color: ButtonColor) => void;
}) {
  return (
    <fieldset className="flex gap-1">
      <legend className="sr-only">{legend}</legend>
      {BUTTON_COLOR_KEYS.map((key) => (
        <label
          key={key}
          title={BUTTON_COLORS[key].label}
          className={`h-6 w-6 cursor-pointer rounded-full border-2 transition-transform has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-white/60 ${
            value === key ? 'scale-110 border-white' : 'border-white/20 hover:border-white/50'
          }`}
          style={{ backgroundColor: BUTTON_COLORS[key].hex }}
        >
          <input
            type="radio"
            className="sr-only"
            name={name}
            checked={value === key}
            onChange={() => onChange(key)}
            aria-label={BUTTON_COLORS[key].label}
          />
        </label>
      ))}
    </fieldset>
  );
}

const ALIGN_LABELS: Record<TextAlign, string> = {
  left: 'Align left',
  center: 'Center',
  right: 'Align right',
  justify: 'Justify',
};

/** Line lengths for each alignment's icon: [width, x] per line, in a 16-wide box. */
const ALIGN_LINES: Record<TextAlign, [number, number][]> = {
  left: [
    [14, 1],
    [9, 1],
    [12, 1],
    [7, 1],
  ],
  center: [
    [14, 1],
    [8, 4],
    [12, 2],
    [6, 5],
  ],
  right: [
    [14, 1],
    [9, 6],
    [12, 3],
    [7, 8],
  ],
  justify: [
    [14, 1],
    [14, 1],
    [14, 1],
    [8, 1],
  ],
};

/** Left, center, right or justified; unset reads as left. */
function AlignPicker({
  value,
  onChange,
}: {
  value: TextAlign | undefined;
  onChange: (align: TextAlign | undefined) => void;
}) {
  const current = value ?? 'left';
  return (
    <fieldset aria-label="Text alignment" className="flex gap-1">
      {TEXT_ALIGNS.map((align) => (
        <button
          key={align}
          type="button"
          title={ALIGN_LABELS[align]}
          aria-label={ALIGN_LABELS[align]}
          aria-pressed={current === align}
          // Left is the default, so it is stored as unset.
          onClick={() => onChange(align === 'left' ? undefined : align)}
          className={`rounded border p-1 ${
            current === align
              ? 'border-white/50 bg-white/15 text-white'
              : 'border-white/10 bg-white/5 text-white/50 hover:border-white/30'
          }`}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path
              d={ALIGN_LINES[align]
                .map(([width, x], line) => `M${x} ${2.75 + line * 3.5}h${width}`)
                .join('')}
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </button>
      ))}
    </fieldset>
  );
}

/** Pyre's logo, none, or an uploaded one with a thumbnail and a way to replace it. */
function LogoPicker({ value, onChange }: { value: string; onChange: (logo: string) => void }) {
  const uploaded = value !== 'pyre' && value !== 'none';
  const [choosingOwn, setChoosingOwn] = useState(false);
  const own = uploaded || choosingOwn;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select
        className={compactSelectClass}
        aria-label="Logo"
        value={own ? 'own' : value}
        onChange={(e) => {
          if (e.target.value === 'own') {
            setChoosingOwn(true);
          } else {
            setChoosingOwn(false);
            onChange(e.target.value);
          }
        }}
      >
        <option value="pyre">Pyre logo</option>
        <option value="own">Your own logo</option>
        <option value="none">No logo</option>
      </select>
      {own && (
        <>
          {uploaded && (
            <img
              src={value}
              alt="Your logo"
              className="h-10 max-w-32 shrink-0 rounded border border-white/10 bg-[#23221c] object-contain p-1"
            />
          )}
          <UploadButton
            label={uploaded ? 'Replace' : 'Upload a logo'}
            onUploaded={(url) => {
              setChoosingOwn(false);
              onChange(url);
            }}
          />
        </>
      )}
    </div>
  );
}

/** The link as it will actually be sent, so nobody has to build tracked links by hand. */
function TrackedLink({
  url,
  label,
  campaign,
  stepKey,
}: {
  url: string;
  label: string;
  campaign: string;
  stepKey: string;
}) {
  const raw = url.trim();
  if (!raw || raw.includes('{{')) return null;
  if (!/^https?:\/\//i.test(raw)) {
    return <p className="text-[11px] text-[var(--pyre-red)]">Links must start with https://</p>;
  }
  if (!isTaggedHost(raw)) {
    return (
      <p className="text-[11px] text-white/40">
        Not tagged (not our site or Momence) - clicks still show on the People tab.
      </p>
    );
  }
  let sent: string;
  try {
    sent = journeyLink(raw, campaign, journeyLinkContent(stepKey, label, raw));
  } catch {
    return null;
  }
  return (
    <p
      className="break-all font-mono text-[10px] text-white/35"
      title="The link as it will be sent"
    >
      Sent as {sent}
    </p>
  );
}
