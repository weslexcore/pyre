// How a reviewer edits the customer-email suggestions Pyre Agent files before
// approving them: a journey edit as what changes step by step (with each
// step's subject and preview line editable), a new journey's name and steps,
// a newsletter draft's subject, preview line, campaign and list next to what
// changes in its blocks, and a campaign's form fields and the links it would
// generate. The full block editors stay on the journey and newsletter pages:
// each card links there, and approving never turns a journey on or sends a
// newsletter. A template edit shows its subject and preview line, editable,
// over a diff of its words; the block editor is on the template's page.

import { CAMPAIGN_TYPES } from '@/lib/campaigns/types';
import type { BlockContent, JourneyDefinition } from '@/lib/email/journeys/schema';
import { TRIGGERS } from '@/lib/email/journeys/schema';
import { TEMPLATE_CATALOG } from '@/lib/email/templates/catalog';
import { templateDocText } from '@/lib/email/templates/text';
import {
  type CampaignFields,
  type CampaignLinkRequest,
  contentChanges,
  journeyLevelChanges,
  journeyStepChanges,
  NEWSLETTER_LISTS,
  type NewsletterCreatePayload,
  type NewsletterEditPayload,
  type StepChange,
} from '@/lib/suggestions/email-kinds';
import { SopDiff } from '../SopDiff';
import { compactInputClass, compactSelectClass } from '../ui';
import type { EditorProps } from './editors';

const labelClass = 'mb-1 block font-mono text-[10px] uppercase tracking-wide text-white/50';
const hintClass = 'mt-1 block font-mono text-[10px] text-white/40';
const CHANGE_TONES: Record<StepChange['change'], string> = {
  added: 'text-emerald-300',
  archived: 'text-white/50',
  restored: 'text-emerald-300',
  removed: 'text-red-300',
  changed: 'text-[var(--pyre-gold)]',
  same: 'text-white/40',
};

function TargetLine({
  href,
  label,
  fallback,
  extra,
}: {
  href?: string | null;
  label?: string;
  fallback: string;
  extra?: string;
}) {
  return (
    <p className="text-xs text-white/60">
      {href ? (
        <a href={href} className="text-[var(--pyre-gold)] underline hover:text-white">
          {label || fallback}
        </a>
      ) : (
        <span>{label || fallback}</span>
      )}
      {extra && <span className="font-mono text-[10px] text-white/40"> · {extra}</span>}
    </p>
  );
}

function TextField({
  id,
  label,
  value,
  onChange,
  disabled,
  maxLength,
  was,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
  maxLength?: number;
  was?: string | null;
}) {
  return (
    <div>
      <label htmlFor={id} className={labelClass}>
        {label}
      </label>
      <input
        id={id}
        className={`${compactInputClass} w-full`}
        value={value}
        maxLength={maxLength}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      />
      {was !== undefined && was !== null && was !== value && (
        <span className={hintClass}>Was: {was || '(empty)'}</span>
      )}
    </div>
  );
}

/** A step's subject and preview line, edited in place on the definition. */
function withStepContent(
  definition: JourneyDefinition,
  key: string,
  patch: { subject?: string; preview?: string }
): JourneyDefinition {
  return {
    ...definition,
    steps: definition.steps.map((s) =>
      s.key === key && s.content.type === 'blocks'
        ? { ...s, content: { ...s.content, ...patch } }
        : s
    ),
  };
}

function StepList({
  definition,
  previous,
  onChange,
  disabled,
  idPrefix,
}: {
  definition: JourneyDefinition;
  previous: JourneyDefinition | null;
  onChange: (next: JourneyDefinition) => void;
  disabled?: boolean;
  idPrefix: string;
}) {
  const changes = journeyStepChanges(previous, definition);
  return (
    <ol className="space-y-2">
      {changes.map((c) => {
        const step = definition.steps.find((s) => s.key === c.key);
        const editable =
          step &&
          step.content.type === 'blocks' &&
          (c.change === 'added' || c.change === 'changed');
        const old = previous?.steps.find((s) => s.key === c.key);
        const oldContent = old && old.content.type === 'blocks' ? old.content : null;
        return (
          <li key={c.key} className="rounded border border-white/10 bg-black/20 px-2 py-1.5">
            <div className="flex flex-wrap items-baseline gap-2 text-xs">
              <span className="text-white/80">{c.name}</span>
              <span className={`font-mono text-[10px] uppercase ${CHANGE_TONES[c.change]}`}>
                {previous ? c.change : 'step'}
              </span>
            </div>
            {c.details.length > 0 && (
              <ul className="mt-1 list-disc pl-4 text-[11px] text-white/60">
                {c.details.map((d) => (
                  <li key={d}>{d}</li>
                ))}
              </ul>
            )}
            {editable && step.content.type === 'blocks' && (
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                <TextField
                  id={`${idPrefix}-${c.key}-subject`}
                  label="Subject"
                  value={step.content.subject}
                  maxLength={200}
                  disabled={disabled}
                  was={oldContent?.subject}
                  onChange={(subject) => onChange(withStepContent(definition, c.key, { subject }))}
                />
                <TextField
                  id={`${idPrefix}-${c.key}-preview`}
                  label="Preview line"
                  value={step.content.preview ?? ''}
                  maxLength={200}
                  disabled={disabled}
                  was={oldContent ? (oldContent.preview ?? '') : undefined}
                  onChange={(preview) => onChange(withStepContent(definition, c.key, { preview }))}
                />
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}

export function JourneyEditEditor({
  value,
  onChange,
  target,
  disabled,
  idPrefix,
}: EditorProps<'journey.edit'>) {
  const level = journeyLevelChanges(value.previousDefinition, value.definition);
  return (
    <div className="space-y-3">
      <TargetLine
        href={target?.href}
        label={target?.label}
        fallback={value.previousName || value.journeyId}
        extra={`revision ${value.baseRevision}`}
      />
      <TextField
        id={`${idPrefix}-name`}
        label="Name"
        value={value.name}
        maxLength={80}
        disabled={disabled}
        was={value.previousName}
        onChange={(name) => onChange({ ...value, name })}
      />
      {level.length > 0 && (
        <p className="text-[11px] text-[var(--pyre-gold)]">Also: {level.join(', ')}.</p>
      )}
      <StepList
        definition={value.definition}
        previous={value.previousDefinition}
        disabled={disabled}
        idPrefix={idPrefix}
        onChange={(definition) => onChange({ ...value, definition })}
      />
      <span className={hintClass}>
        Approving saves a new revision. Whether the journey is on, and in test mode, does not
        change. Open the journey to edit the email bodies.
      </span>
    </div>
  );
}

export function JourneyCreateEditor({
  value,
  onChange,
  disabled,
  idPrefix,
}: EditorProps<'journey.create'>) {
  return (
    <div className="space-y-3">
      <TextField
        id={`${idPrefix}-name`}
        label="Name"
        value={value.name}
        maxLength={80}
        disabled={disabled}
        onChange={(name) => onChange({ ...value, name })}
      />
      <p className="text-xs text-white/60">
        <span className="font-mono text-[10px] text-white/40">{value.id}</span> ·{' '}
        {TRIGGERS[value.definition.trigger.type].label}
        {value.definition.description ? ` · ${value.definition.description}` : ''}
      </p>
      <StepList
        definition={value.definition}
        previous={null}
        disabled={disabled}
        idPrefix={idPrefix}
        onChange={(definition) => onChange({ ...value, definition })}
      />
      <span className={hintClass}>
        Approving creates it switched off and in test mode: nobody is emailed until someone turns it
        on from its page.
      </span>
    </div>
  );
}

type NewsletterValue = Omit<NewsletterCreatePayload, 'list'> & Pick<NewsletterEditPayload, 'list'>;

function NewsletterFields({
  value,
  onChange,
  disabled,
  idPrefix,
  previous,
}: {
  value: NewsletterValue;
  onChange: (next: NewsletterValue) => void;
  disabled?: boolean;
  idPrefix: string;
  previous?: { campaign: string; content: BlockContent | null };
}) {
  const setContent = (patch: Partial<BlockContent>) =>
    onChange({ ...value, content: { ...value.content, ...patch } });
  return (
    <>
      <div className="grid gap-2 sm:grid-cols-2">
        <TextField
          id={`${idPrefix}-subject`}
          label="Subject"
          value={value.content.subject}
          maxLength={200}
          disabled={disabled}
          was={previous?.content?.subject}
          onChange={(subject) => setContent({ subject })}
        />
        <TextField
          id={`${idPrefix}-preview`}
          label="Preview line"
          value={value.content.preview ?? ''}
          maxLength={200}
          disabled={disabled}
          was={previous?.content ? (previous.content.preview ?? '') : undefined}
          onChange={(preview) => setContent({ preview })}
        />
        <TextField
          id={`${idPrefix}-campaign`}
          label="Campaign slug"
          value={value.campaign}
          maxLength={64}
          disabled={disabled}
          was={previous?.campaign}
          onChange={(campaign) => onChange({ ...value, campaign: campaign.toLowerCase() })}
        />
        <div>
          <label htmlFor={`${idPrefix}-list`} className={labelClass}>
            List
          </label>
          <select
            id={`${idPrefix}-list`}
            className={`${compactSelectClass} w-full`}
            value={value.list}
            disabled={disabled || value.list === 'segment'}
            onChange={(e) =>
              onChange({ ...value, list: e.target.value as NewsletterCreatePayload['list'] })
            }
          >
            {value.list === 'segment' && (
              <option value="segment">A segment (set on its page)</option>
            )}
            {NEWSLETTER_LISTS.map((list) => (
              <option key={list} value={list}>
                {list === 'newsletter' ? 'Newsletter' : 'Volunteer list'}
              </option>
            ))}
          </select>
        </div>
      </div>
      <details className="text-[11px] text-white/60">
        <summary className="cursor-pointer font-mono text-[10px] uppercase tracking-wide text-white/50">
          {value.content.format === 'plain'
            ? 'The email (plain text)'
            : value.content.format === 'html'
              ? 'The email (custom HTML)'
              : `The email (${value.content.blocks.length} blocks)`}
        </summary>
        {value.content.format === 'html' && (
          <iframe
            title="The email"
            srcDoc={value.content.html}
            sandbox=""
            className="mt-1 h-96 w-full rounded border border-white/10 bg-white"
          />
        )}
        <div className="mt-1 space-y-1 whitespace-pre-wrap">
          {(value.content.format === 'html' ? [] : value.content.blocks).map((b, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: blocks have no ids
            <p key={i}>
              <span className="font-mono text-[10px] text-white/40">{b.type}</span>{' '}
              {'text' in b
                ? b.text
                : 'items' in b
                  ? b.items.join(' / ')
                  : 'label' in b
                    ? b.label
                    : ''}
            </p>
          ))}
        </div>
      </details>
    </>
  );
}

export function NewsletterCreateEditor({
  value,
  onChange,
  disabled,
  idPrefix,
}: EditorProps<'newsletter.create'>) {
  return (
    <div className="space-y-3">
      <NewsletterFields
        value={value}
        // A new draft is only ever for a whole list.
        onChange={(next) => onChange({ ...value, ...next, list: next.list as typeof value.list })}
        disabled={disabled}
        idPrefix={idPrefix}
      />
      <span className={hintClass}>
        Approving saves a draft on the Newsletters page. It is never sent from here: an admin sends
        it from the issue&apos;s page.
      </span>
    </div>
  );
}

export function NewsletterEditEditor({
  value,
  onChange,
  target,
  disabled,
  idPrefix,
}: EditorProps<'newsletter.edit'>) {
  const changes = contentChanges(value.previousContent, value.content);
  return (
    <div className="space-y-3">
      <TargetLine
        href={target?.href}
        label={target?.label}
        fallback={value.previousCampaign || value.campaign}
        extra="draft"
      />
      {changes.length > 0 && (
        <ul className="list-disc pl-4 text-[11px] text-[var(--pyre-gold)]">
          {changes.map((c) => (
            <li key={c}>{c}</li>
          ))}
        </ul>
      )}
      <NewsletterFields
        value={value}
        onChange={(next) => onChange({ ...value, ...next })}
        disabled={disabled}
        idPrefix={idPrefix}
        previous={{ campaign: value.previousCampaign, content: value.previousContent }}
      />
      <span className={hintClass}>
        Approving saves the draft. It is never sent from here: an admin sends it from the
        issue&apos;s page.
      </span>
    </div>
  );
}

function LinkList({
  links,
  onChange,
  disabled,
}: {
  links: CampaignLinkRequest[];
  onChange: (next: CampaignLinkRequest[]) => void;
  disabled?: boolean;
}) {
  if (links.length === 0) return null;
  return (
    <div>
      <span className={labelClass}>Links to generate</span>
      <ul className="space-y-1">
        {links.map((link, i) => (
          <li
            key={`${link.placementKey}-${link.variant}-${link.sourceOverride}-${link.label}`}
            className="flex items-center gap-2 text-[11px] text-white/70"
          >
            <span className="min-w-0 flex-1">
              {link.placementKey}
              {link.variant ? ` (${link.variant})` : ''}
              {link.sourceOverride ? ` · ${link.sourceOverride}` : ''}
              {link.label ? ` · ${link.label}` : ''}
            </span>
            <button
              type="button"
              disabled={disabled}
              className="font-mono text-[10px] uppercase text-white/50 underline hover:text-white"
              onClick={() => onChange(links.filter((_, j) => j !== i))}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function CampaignFieldInputs({
  value,
  onChange,
  disabled,
  idPrefix,
  previous,
}: {
  value: Partial<CampaignFields>;
  onChange: (next: Partial<CampaignFields>) => void;
  disabled?: boolean;
  idPrefix: string;
  previous?: Partial<CampaignFields>;
}) {
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {value.name !== undefined && (
        <TextField
          id={`${idPrefix}-name`}
          label="Name"
          value={value.name}
          maxLength={80}
          disabled={disabled}
          was={previous?.name}
          onChange={(name) => onChange({ ...value, name })}
        />
      )}
      {value.type !== undefined && (
        <div>
          <label htmlFor={`${idPrefix}-type`} className={labelClass}>
            Kind
          </label>
          <select
            id={`${idPrefix}-type`}
            className={`${compactSelectClass} w-full`}
            value={value.type}
            disabled={disabled}
            onChange={(e) => onChange({ ...value, type: e.target.value as CampaignFields['type'] })}
          >
            {CAMPAIGN_TYPES.map((t) => (
              <option key={t.key} value={t.key}>
                {t.label}
              </option>
            ))}
          </select>
        </div>
      )}
      {value.startsAt !== undefined && (
        <TextField
          id={`${idPrefix}-starts`}
          label="Starts (YYYY-MM-DD)"
          value={value.startsAt}
          maxLength={10}
          disabled={disabled}
          was={previous?.startsAt}
          onChange={(startsAt) => onChange({ ...value, startsAt })}
        />
      )}
      {value.endsAt !== undefined && (
        <TextField
          id={`${idPrefix}-ends`}
          label="Ends (YYYY-MM-DD)"
          value={value.endsAt}
          maxLength={10}
          disabled={disabled}
          was={previous?.endsAt}
          onChange={(endsAt) => onChange({ ...value, endsAt })}
        />
      )}
      {value.destination !== undefined && (
        <p className="text-[11px] text-white/60 sm:col-span-2">
          Points to: {value.destination.kind}
          {value.destination.value ? ` (${value.destination.value})` : ''}
        </p>
      )}
      {value.notes !== undefined && (
        <div className="sm:col-span-2">
          <label htmlFor={`${idPrefix}-notes`} className={labelClass}>
            Notes
          </label>
          <textarea
            id={`${idPrefix}-notes`}
            className={`${compactInputClass} min-h-16 w-full`}
            value={value.notes}
            maxLength={1000}
            disabled={disabled}
            onChange={(e) => onChange({ ...value, notes: e.target.value })}
          />
        </div>
      )}
      {value.goals !== undefined && value.goals.length > 0 && (
        <p className="text-[11px] text-white/60 sm:col-span-2">
          Goals: {value.goals.map((g) => `${g.metric} ${g.target}`).join(', ')}
        </p>
      )}
    </div>
  );
}

export function CampaignCreateEditor({
  value,
  onChange,
  disabled,
  idPrefix,
}: EditorProps<'campaign.create'>) {
  return (
    <div className="space-y-3">
      <CampaignFieldInputs
        value={value.fields}
        onChange={(fields) => onChange({ ...value, fields: fields as CampaignFields })}
        disabled={disabled}
        idPrefix={idPrefix}
      />
      <LinkList
        links={value.links}
        onChange={(links) => onChange({ ...value, links })}
        disabled={disabled}
      />
      <span className={hintClass}>
        Approving creates the campaign on the Campaigns page. Its slug comes from the name and never
        changes after.
      </span>
    </div>
  );
}

export function CampaignEditEditor({
  value,
  onChange,
  target,
  disabled,
  idPrefix,
}: EditorProps<'campaign.edit'>) {
  return (
    <div className="space-y-3">
      <TargetLine
        href={target?.href}
        label={target?.label}
        fallback={value.previous.name || value.campaignId}
        extra={value.previous.slug}
      />
      {value.changes.status && value.changes.status !== value.previous.status && (
        <p className="text-[11px] text-[var(--pyre-gold)]">
          {value.changes.status === 'archived'
            ? 'Archives the campaign.'
            : 'Restores the campaign.'}
        </p>
      )}
      <CampaignFieldInputs
        value={value.changes}
        onChange={(changes) => onChange({ ...value, changes: { ...value.changes, ...changes } })}
        disabled={disabled}
        idPrefix={idPrefix}
        previous={value.previous}
      />
      <LinkList
        links={value.addLinks}
        onChange={(addLinks) => onChange({ ...value, addLinks })}
        disabled={disabled}
      />
    </div>
  );
}

export function EmailTemplateEditEditor({
  value,
  onChange,
  target,
  disabled,
  idPrefix,
}: EditorProps<'email_template.edit'>) {
  const meta = TEMPLATE_CATALOG[value.key];
  const setDoc = (patch: Partial<typeof value.doc>) =>
    onChange({ ...value, doc: { ...value.doc, ...patch } });
  return (
    <div className="space-y-3">
      <TargetLine
        href={target?.href}
        label={target?.label}
        fallback={meta?.label ?? value.key}
        extra={`revision ${value.baseRevision}`}
      />
      {meta?.warning && <p className="text-[11px] text-[var(--pyre-gold)]">{meta.warning}</p>}
      <div className="grid gap-2 sm:grid-cols-2">
        <TextField
          id={`${idPrefix}-subject`}
          label="Subject"
          value={value.doc.subject}
          maxLength={400}
          disabled={disabled}
          was={value.previousDoc?.subject}
          onChange={(subject) => setDoc({ subject })}
        />
        <TextField
          id={`${idPrefix}-preheader`}
          label="Preview line"
          value={value.doc.preheader}
          maxLength={400}
          disabled={disabled}
          was={value.previousDoc?.preheader}
          onChange={(preheader) => setDoc({ preheader })}
        />
      </div>
      {value.previousDoc ? (
        <SopDiff
          before={templateDocText(value.previousDoc)}
          after={templateDocText(value.doc)}
          context={2}
        />
      ) : (
        <pre className="max-h-64 overflow-auto rounded border border-white/10 bg-black/30 p-3 font-mono text-xs whitespace-pre-wrap">
          {templateDocText(value.doc)}
        </pre>
      )}
      <span className={hintClass}>
        Approving saves a new revision, and emails sent after it use the new words. Whether the
        email is live does not change. Open the template to edit the blocks.
        {meta?.group === 'staff' ? ' Staff emails are approved by admins only.' : ''}
      </span>
    </div>
  );
}
