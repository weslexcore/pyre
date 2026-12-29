// The email suggestion kinds Pyre Agent files: journeys, newsletter drafts,
// marketing campaigns, and the words of the coded emails. Their payloads, shape checks, one-line
// descriptions, and the page whose holders may approve each (as well as the
// admins and the Suggestions page). Pure and client-bundle-safe, like
// ./types, which folds these into PAYLOAD_PARSERS and describeSuggestion; the
// live checks and the writes are the handlers in ./kinds.
//
// Journey and newsletter payloads carry the whole definition or content, the
// way their editors save it, plus what it is being made against (a journey's
// revision, a draft's updated_at) and the version as it stood, so the card
// can show what changes and approving can refuse a change someone has since
// overtaken. A template edit carries the whole document of one coded email
// (lib/email/templates) and its revision the same way. Campaign payloads use the Campaigns form's own fields, which
// lib/campaigns/validate checks on approval.

import type {
  CampaignGoal,
  CampaignStatus,
  CampaignType,
  DestinationKind,
} from '@/lib/campaigns/types';
import {
  type BlockContent,
  blockContentSchema,
  definitionSchema,
  JOURNEY_ID_RE,
  type JourneyDefinition,
} from '@/lib/email/journeys/schema';
import {
  type EditableTemplateKey,
  isEditableTemplateKey,
  TEMPLATE_CATALOG,
  templateHref,
} from '@/lib/email/templates/catalog';
import {
  parseTemplateDoc,
  type TemplateDoc,
  templateDocSchema,
} from '@/lib/email/templates/schema';

export const EMAIL_SUGGESTION_KINDS = [
  'journey.create',
  'journey.edit',
  'newsletter.create',
  'newsletter.edit',
  'campaign.create',
  'campaign.edit',
  'email_template.edit',
] as const;
export type EmailSuggestionKind = (typeof EMAIL_SUGGESTION_KINDS)[number];

export function isEmailSuggestionKind(value: unknown): value is EmailSuggestionKind {
  return typeof value === 'string' && (EMAIL_SUGGESTION_KINDS as readonly string[]).includes(value);
}

/** The page whose holders approve (and must hold to apply) each kind. */
export const EMAIL_KIND_PAGES: Record<EmailSuggestionKind, string> = {
  'journey.create': '/admin/journeys',
  'journey.edit': '/admin/journeys',
  'newsletter.create': '/admin/newsletters',
  'newsletter.edit': '/admin/newsletters',
  'campaign.create': '/admin/campaigns',
  'campaign.edit': '/admin/campaigns',
  // Staff emails also need an admin to apply (catalog canEditTemplate).
  'email_template.edit': '/admin/email-templates',
};

export const EMAIL_KIND_LABELS: Record<EmailSuggestionKind, string> = {
  'journey.create': 'New journey',
  'journey.edit': 'Journey edit',
  'newsletter.create': 'New newsletter',
  'newsletter.edit': 'Newsletter edit',
  'campaign.create': 'New campaign',
  'campaign.edit': 'Campaign edit',
  'email_template.edit': 'Email wording',
};

export const NEWSLETTER_CAMPAIGN_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const NEWSLETTER_LISTS = ['newsletter', 'volunteer'] as const;
export type NewsletterListKey = (typeof NEWSLETTER_LISTS)[number];
const NAME_MAX = 80;
const NOTE_MAX = 300;
export const MAX_SUGGESTED_LINKS = 12;

// --- Payloads ---

/** A new definition (and name) for a journey, made against `baseRevision`. */
export interface JourneyEditPayload {
  journeyId: string;
  baseRevision: number;
  name: string;
  definition: JourneyDefinition;
  /** Saved as the revision's note. */
  note: string;
  /** The journey as it stood at `baseRevision`, for the diff. */
  previousName: string;
  previousDefinition: JourneyDefinition | null;
}

/** A new journey. Approving creates it switched off and in test mode. */
export interface JourneyCreatePayload {
  id: string;
  name: string;
  definition: JourneyDefinition;
}

/** A new newsletter draft. Approving never sends it. */
export interface NewsletterCreatePayload {
  campaign: string;
  list: NewsletterListKey;
  content: BlockContent;
}

/** New content for a draft, made against its `baseUpdatedAt`. Approving never sends it. */
export interface NewsletterEditPayload extends Omit<NewsletterCreatePayload, 'list'> {
  newsletterId: string;
  /**
   * 'segment' for a draft that goes to one. An edit never moves a draft to or
   * from a segment: that is done on its page, so this one is kept as it is.
   */
  list: NewsletterListKey | 'segment';
  baseUpdatedAt: string;
  previousCampaign: string;
  previousList: NewsletterListKey | 'segment';
  previousContent: BlockContent | null;
}

/** The Campaigns form's fields (lib/campaigns/validate normalizes them). */
export interface CampaignFields {
  name: string;
  type: CampaignType;
  destination: { kind: Exclude<DestinationKind, ''>; value: string };
  startsAt: string;
  endsAt: string;
  notes: string;
  goals: CampaignGoal[];
}

/** One placement link to generate, as the detail page asks for it. */
export interface CampaignLinkRequest {
  placementKey: string;
  variant: string;
  /** For placements that ask for a source (a partner's name). */
  sourceOverride: string;
  label: string;
  /** For the custom placement only. */
  custom: { source: string; medium: string; content: string; term: string } | null;
}

export interface CampaignCreatePayload {
  fields: CampaignFields;
  links: CampaignLinkRequest[];
}

export interface CampaignEditPayload {
  campaignId: string;
  /** The campaign's updatedAt (ms) when this was made: approving after a newer save is a conflict. */
  baseUpdatedAt: number;
  /** The fields to change; absent ones stay as they are. */
  changes: Partial<CampaignFields> & { status?: CampaignStatus };
  addLinks: CampaignLinkRequest[];
  /** The campaign as it stood, for the card. */
  previous: Partial<CampaignFields> & { slug?: string; status?: CampaignStatus };
}

/**
 * New words for one of the coded emails (lib/email/templates), made against
 * the revision `read_email_templates` returned. The whole document: subject,
 * preview line and blocks, slots kept.
 */
export interface EmailTemplateEditPayload {
  key: EditableTemplateKey;
  baseRevision: number;
  doc: TemplateDoc;
  /** Saved as the revision's note. */
  note: string;
  /** The words as they stood at `baseRevision`, for the diff. */
  previousDoc: TemplateDoc | null;
}

export interface EmailPayloadByKind {
  'journey.create': JourneyCreatePayload;
  'journey.edit': JourneyEditPayload;
  'newsletter.create': NewsletterCreatePayload;
  'newsletter.edit': NewsletterEditPayload;
  'campaign.create': CampaignCreatePayload;
  'campaign.edit': CampaignEditPayload;
  'email_template.edit': EmailTemplateEditPayload;
}

// --- Shape checks ---

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

function asObject(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null;
}

function str(value: unknown, cap = 10_000): string {
  return typeof value === 'string' ? value.trim().slice(0, cap) : '';
}

function fail<T>(error: string): Parsed<T> {
  return { ok: false, error };
}

/** Zod issues as one line the model can act on: "steps.1.content.subject: Required; …". */
function issuesOf(error: { issues: { path: PropertyKey[]; message: string }[] }): string {
  return error.issues
    .slice(0, 8)
    .map((i) => `${i.path.length > 0 ? `${i.path.map(String).join('.')}: ` : ''}${i.message}`)
    .join('; ');
}

function parseDefinition(raw: unknown): Parsed<JourneyDefinition> {
  const parsed = definitionSchema.safeParse(raw);
  return parsed.success
    ? { ok: true, value: parsed.data }
    : fail(`definition is not valid: ${issuesOf(parsed.error)}`);
}

function looseDefinition(raw: unknown): JourneyDefinition | null {
  const parsed = definitionSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function parseContent(raw: unknown): Parsed<BlockContent> {
  const parsed = blockContentSchema.safeParse(raw);
  return parsed.success
    ? { ok: true, value: parsed.data }
    : fail(`content is not valid: ${issuesOf(parsed.error)}`);
}

function looseContent(raw: unknown): BlockContent | null {
  const parsed = blockContentSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function parseJourneyEdit(raw: unknown): Parsed<JourneyEditPayload> {
  const o = asObject(raw);
  if (!o) return fail('payload must be an object');
  const journeyId = str(o.journeyId, 60);
  if (!JOURNEY_ID_RE.test(journeyId))
    return fail('journeyId must be a journey id from get_journeys');
  const baseRevision = Number(o.baseRevision);
  if (!Number.isInteger(baseRevision) || baseRevision < 1) {
    return fail('baseRevision must be the revision read_journey returned');
  }
  const definition = parseDefinition(o.definition);
  if (!definition.ok) return definition;
  const name = str(o.name, NAME_MAX);
  return {
    ok: true,
    value: {
      journeyId,
      baseRevision,
      name,
      definition: definition.value,
      note: str(o.note, NOTE_MAX),
      previousName: str(o.previousName, NAME_MAX),
      previousDefinition: looseDefinition(o.previousDefinition),
    },
  };
}

function parseJourneyCreate(raw: unknown): Parsed<JourneyCreatePayload> {
  const o = asObject(raw);
  if (!o) return fail('payload must be an object');
  const id = str(o.id, 60).toLowerCase();
  if (!JOURNEY_ID_RE.test(id)) {
    return fail('id must be 2-48 lowercase letters, numbers and dashes, e.g. lapsed-welcome-back');
  }
  const name = str(o.name, NAME_MAX);
  if (!name) return fail('name is required');
  const definition = parseDefinition(o.definition);
  if (!definition.ok) return definition;
  return { ok: true, value: { id, name, definition: definition.value } };
}

function parseList(value: unknown): NewsletterListKey | null {
  const list = str(value, 20) || 'newsletter';
  return (NEWSLETTER_LISTS as readonly string[]).includes(list)
    ? (list as NewsletterListKey)
    : null;
}

function parseNewsletterCreate(raw: unknown): Parsed<NewsletterCreatePayload> {
  const o = asObject(raw);
  if (!o) return fail('payload must be an object');
  const campaign = str(o.campaign, 64).toLowerCase();
  if (!NEWSLETTER_CAMPAIGN_RE.test(campaign)) {
    return fail('campaign must be lowercase letters, numbers and dashes, like newsletter-2026-12');
  }
  const list = parseList(o.list);
  if (!list) return fail('list must be newsletter or volunteer');
  const content = parseContent(o.content);
  if (!content.ok) return content;
  return { ok: true, value: { campaign, list, content: content.value } };
}

function parseNewsletterEdit(raw: unknown): Parsed<NewsletterEditPayload> {
  const o = asObject(raw);
  if (!o) return fail('payload must be an object');
  const newsletterId = str(o.newsletterId, 60);
  if (!/^[0-9a-f-]{36}$/i.test(newsletterId)) {
    return fail('newsletterId must be an issue id from get_newsletters');
  }
  const toSegment = o.list === 'segment';
  const base = parseNewsletterCreate(toSegment ? { ...o, list: 'newsletter' } : o);
  if (!base.ok) return base;
  return {
    ok: true,
    value: {
      newsletterId,
      ...base.value,
      ...(toSegment && { list: 'segment' as const }),
      baseUpdatedAt: str(o.baseUpdatedAt, 40),
      previousCampaign: str(o.previousCampaign, 64),
      previousList:
        o.previousList === 'segment' ? 'segment' : (parseList(o.previousList) ?? 'newsletter'),
      previousContent: looseContent(o.previousContent),
    },
  };
}

function parseLink(raw: unknown): Parsed<CampaignLinkRequest> {
  const o = asObject(raw);
  if (!o) return fail('each link must be an object');
  const placementKey = str(o.placementKey, 60);
  if (!placementKey) return fail('each link needs a placementKey');
  const custom = asObject(o.custom);
  return {
    ok: true,
    value: {
      placementKey,
      variant: str(o.variant, 40),
      sourceOverride: str(o.sourceOverride, 60),
      label: str(o.label, 120),
      custom: custom
        ? {
            source: str(custom.source, 60),
            medium: str(custom.medium, 60),
            content: str(custom.content, 60),
            term: str(custom.term, 60),
          }
        : null,
    },
  };
}

function parseLinks(raw: unknown): Parsed<CampaignLinkRequest[]> {
  if (raw === undefined || raw === null) return { ok: true, value: [] };
  if (!Array.isArray(raw)) return fail('links must be a list');
  if (raw.length > MAX_SUGGESTED_LINKS) return fail(`at most ${MAX_SUGGESTED_LINKS} links`);
  const out: CampaignLinkRequest[] = [];
  for (const entry of raw) {
    const link = parseLink(entry);
    if (!link.ok) return link;
    out.push(link.value);
  }
  return { ok: true, value: out };
}

/** Campaign fields as the form sends them; values are checked on approval. */
function parseFields(raw: unknown, partial: boolean): Parsed<Partial<CampaignFields>> {
  const o = asObject(raw);
  if (!o) return fail('campaign fields must be an object');
  const out: Partial<CampaignFields> = {};
  if ('name' in o || !partial) {
    const name = str(o.name, NAME_MAX);
    if (!name) return fail('a campaign needs a name');
    out.name = name;
  }
  if ('type' in o || !partial) out.type = str(o.type, 20) as CampaignType;
  if ('destination' in o || !partial) {
    const d = asObject(o.destination);
    if (!d) return fail('destination must be { kind, value }');
    out.destination = {
      kind: str(d.kind, 20) as Exclude<DestinationKind, ''>,
      value: str(d.value, 2048),
    };
  }
  if ('startsAt' in o || !partial) out.startsAt = str(o.startsAt, 10);
  if ('endsAt' in o || !partial) out.endsAt = str(o.endsAt, 10);
  if ('notes' in o || !partial) out.notes = str(o.notes, 1000);
  if ('goals' in o || !partial) {
    if (o.goals !== undefined && o.goals !== null && !Array.isArray(o.goals)) {
      return fail('goals must be a list of { metric, target }');
    }
    out.goals = ((o.goals as unknown[] | undefined) ?? []).map((g) => {
      const goal = asObject(g) ?? {};
      return { metric: str(goal.metric, 40), target: Number(goal.target) } as CampaignGoal;
    });
  }
  return { ok: true, value: out };
}

function parseCampaignCreate(raw: unknown): Parsed<CampaignCreatePayload> {
  const o = asObject(raw);
  if (!o) return fail('payload must be an object');
  const fields = parseFields(o.fields, false);
  if (!fields.ok) return fields;
  const links = parseLinks(o.links);
  if (!links.ok) return links;
  return { ok: true, value: { fields: fields.value as CampaignFields, links: links.value } };
}

function parseCampaignEdit(raw: unknown): Parsed<CampaignEditPayload> {
  const o = asObject(raw);
  if (!o) return fail('payload must be an object');
  const campaignId = str(o.campaignId, 80);
  if (!campaignId) return fail('campaignId must be a campaign id from get_campaigns');
  const fields = parseFields(o.changes ?? {}, true);
  if (!fields.ok) return fields;
  const changes: CampaignEditPayload['changes'] = { ...fields.value };
  const changesObj = asObject(o.changes) ?? {};
  if ('status' in changesObj) {
    const status = str(changesObj.status, 20);
    if (status !== 'active' && status !== 'archived')
      return fail('status must be active or archived');
    changes.status = status;
  }
  const links = parseLinks(o.addLinks);
  if (!links.ok) return links;
  if (Object.keys(changes).length === 0 && links.value.length === 0) {
    return fail('the edit changes nothing: give changes or addLinks');
  }
  const previous = asObject(o.previous) ?? {};
  const previousFields = parseFields(previous, true);
  return {
    ok: true,
    value: {
      campaignId,
      baseUpdatedAt: Number(o.baseUpdatedAt) || 0,
      changes,
      addLinks: links.value,
      previous: {
        ...(previousFields.ok ? previousFields.value : {}),
        ...(typeof previous.slug === 'string' ? { slug: previous.slug } : {}),
        ...(previous.status === 'active' || previous.status === 'archived'
          ? { status: previous.status }
          : {}),
      },
    },
  };
}

function parseEmailTemplateEdit(raw: unknown): Parsed<EmailTemplateEditPayload> {
  const o = asObject(raw);
  if (!o) return fail('payload must be an object');
  const key = str(o.key, 60);
  if (!isEditableTemplateKey(key)) {
    return fail('key must be an editable template key from read_email_templates');
  }
  const baseRevision = Number(o.baseRevision);
  if (!Number.isInteger(baseRevision) || baseRevision < 1) {
    return fail('baseRevision must be the revision read_email_templates returned');
  }
  const doc = parseTemplateDoc(key, o.doc);
  if (!doc.ok) return fail(`doc is not valid: ${doc.issues.slice(0, 8).join('; ')}`);
  const previous = templateDocSchema.safeParse(o.previousDoc);
  return {
    ok: true,
    value: {
      key,
      baseRevision,
      doc: doc.doc,
      note: str(o.note, NOTE_MAX),
      previousDoc: previous.success ? previous.data : null,
    },
  };
}

export const EMAIL_PAYLOAD_PARSERS: {
  [K in EmailSuggestionKind]: (raw: unknown) => Parsed<EmailPayloadByKind[K]>;
} = {
  'journey.create': parseJourneyCreate,
  'journey.edit': parseJourneyEdit,
  'newsletter.create': parseNewsletterCreate,
  'newsletter.edit': parseNewsletterEdit,
  'campaign.create': parseCampaignCreate,
  'campaign.edit': parseCampaignEdit,
  'email_template.edit': parseEmailTemplateEdit,
};

// --- Describing ---

/** One line for the inbox and the notification. */
export function describeEmailSuggestion(kind: EmailSuggestionKind, payload: unknown): string {
  const o = asObject(payload) ?? {};
  switch (kind) {
    case 'journey.create':
      return `New journey: ${str(o.name) || str(o.id) || 'untitled'}`;
    case 'journey.edit':
      return `Edit journey: ${str(o.previousName) || str(o.name) || str(o.journeyId) || 'untitled'}`;
    case 'newsletter.create': {
      const content = asObject(o.content);
      return `New newsletter: ${str(content?.subject) || str(o.campaign) || 'untitled'}`;
    }
    case 'newsletter.edit': {
      const content = asObject(o.content);
      return `Edit newsletter: ${str(content?.subject) || str(o.campaign) || 'untitled'}`;
    }
    case 'campaign.create':
      return `New campaign: ${str(asObject(o.fields)?.name) || 'untitled'}`;
    case 'campaign.edit': {
      const previous = asObject(o.previous);
      const changes = asObject(o.changes);
      return `Edit campaign: ${str(previous?.name) || str(changes?.name) || 'a campaign'}`;
    }
    case 'email_template.edit': {
      const key = str(o.key);
      return `Edit email: ${isEditableTemplateKey(key) ? TEMPLATE_CATALOG[key].label : key || 'a template'}`;
    }
  }
}

/** Where each kind's result opens. */
export function journeyHref(id: string): string {
  return `/admin/journeys/${encodeURIComponent(id)}`;
}
export function newsletterHref(id: string): string {
  return `/admin/newsletters/${encodeURIComponent(id)}`;
}
export function campaignHref(id: string): string {
  return `/admin/campaigns/${encodeURIComponent(id)}`;
}
export { templateHref };

// --- What a journey or newsletter change does, step by step (for the card) ---

export interface StepChange {
  key: string;
  name: string;
  change: 'added' | 'archived' | 'restored' | 'removed' | 'changed' | 'same';
  /** Plain words for what changed on a changed step. */
  details: string[];
}

function blockText(content: BlockContent | null | undefined): string[] {
  if (!content) return [];
  return content.blocks.map((b) => {
    switch (b.type) {
      case 'heading':
      case 'paragraph':
      case 'signoff':
        return `${b.type}: ${b.text}`;
      case 'list':
        return `list: ${b.items.join(' | ')}`;
      case 'button':
        return `button: ${b.label} -> ${b.url}`;
      case 'image':
        return `image: ${b.alt || b.src}`;
      case 'event':
        return `event ${b.tags ? `next ${b.limit} tagged ${b.tags.join(' or ')}` : b.eventId}: ${b.image} | ${b.title} | ${b.text} | ${b.buttonLabel} | ${b.buttonColor}`;
      default:
        return b.type;
    }
  });
}

/** What differs between two pieces of block content, in plain words. */
export function contentChanges(before: BlockContent | null, after: BlockContent): string[] {
  if (!before) return ['new content'];
  const out: string[] = [];
  if (before.format !== after.format) {
    out.push(
      after.format === 'plain'
        ? 'now a plain text email'
        : after.format === 'html'
          ? 'now a custom HTML email'
          : 'now a designed email'
    );
  }
  if (after.format === 'html' && before.html !== after.html) out.push('HTML changed');
  if (before.subject !== after.subject)
    out.push(`subject: "${before.subject}" -> "${after.subject}"`);
  if ((before.preview ?? '') !== (after.preview ?? '')) {
    out.push(`preview: "${before.preview ?? ''}" -> "${after.preview ?? ''}"`);
  }
  const a = blockText(before);
  const b = blockText(after);
  if (a.join('\n') !== b.join('\n')) {
    const changed = b.filter((line, i) => a[i] !== line).length + Math.max(0, a.length - b.length);
    out.push(
      `${changed} block${changed === 1 ? '' : 's'} changed (${a.length} -> ${b.length} blocks)`
    );
  }
  if (before.background !== after.background) out.push('background changed');
  return out;
}

/** Each step of a journey edit: added, archived, changed (and how), or the same. */
export function journeyStepChanges(
  before: JourneyDefinition | null,
  after: JourneyDefinition
): StepChange[] {
  const out: StepChange[] = [];
  for (const step of after.steps) {
    const old = before?.steps.find((s) => s.key === step.key);
    if (!old) {
      out.push({ key: step.key, name: step.name || step.key, change: 'added', details: [] });
      continue;
    }
    if (!old.archived && step.archived) {
      out.push({ key: step.key, name: step.name || step.key, change: 'archived', details: [] });
      continue;
    }
    if (old.archived && !step.archived) {
      out.push({ key: step.key, name: step.name || step.key, change: 'restored', details: [] });
      continue;
    }
    const details: string[] = [];
    if (old.name !== step.name) details.push(`name: "${old.name}" -> "${step.name}"`);
    if (
      old.timing.anchor !== step.timing.anchor ||
      old.timing.offsetHours !== step.timing.offsetHours ||
      old.sendImmediately !== step.sendImmediately
    ) {
      details.push('timing changed');
    }
    if (JSON.stringify(old.skipIf) !== JSON.stringify(step.skipIf))
      details.push('skip rules changed');
    if (JSON.stringify(old.actions) !== JSON.stringify(step.actions))
      details.push('actions changed');
    if (old.content.type !== step.content.type) {
      details.push(
        step.content.type === 'none' ? 'no longer sends an email' : 'now sends an email'
      );
    } else if (old.content.type === 'blocks' && step.content.type === 'blocks') {
      details.push(...contentChanges(old.content, step.content));
    }
    out.push({
      key: step.key,
      name: step.name || step.key,
      change: details.length > 0 ? 'changed' : 'same',
      details,
    });
  }
  for (const old of before?.steps ?? []) {
    if (!after.steps.some((s) => s.key === old.key)) {
      out.push({ key: old.key, name: old.name || old.key, change: 'removed', details: [] });
    }
  }
  return out;
}

/** Changes to the journey as a whole (trigger, rules, campaign). */
export function journeyLevelChanges(
  before: JourneyDefinition | null,
  after: JourneyDefinition
): string[] {
  if (!before) return [];
  const out: string[] = [];
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  if (!same(before.trigger, after.trigger)) out.push('trigger changed');
  if (!same(before.enrollIf, after.enrollIf)) out.push('who enrolls changed');
  if (!same(before.exitIf, after.exitIf)) out.push('exit rules changed');
  if (!same(before.reentry, after.reentry)) out.push('re-entry changed');
  if (!same(before.onEnd, after.onEnd)) out.push('end actions changed');
  if ((before.completionTag ?? '') !== (after.completionTag ?? ''))
    out.push('completion tag changed');
  if ((before.campaign ?? '') !== (after.campaign ?? '')) out.push('campaign changed');
  if (before.description !== after.description) out.push('description changed');
  return out;
}
