import { z } from 'zod';
import { contentStrings, tokensIn } from '../journeys/merge-fields';
import { basicBlockSchemas, emailBackgroundSchema, emailLogoSchema } from '../journeys/schema';
import { type EditableTemplateKey, TEMPLATE_CATALOG, type TemplateMeta } from './catalog';
import { conditionalError, conditionFields, withoutConditionTags } from './conditionals';

// The words of a coded email, as stored in email_templates: a subject, an
// inbox preheader, and content built from the journey/newsletter blocks plus
// one more kind, the slot — a coded section (a booking card, a shift table)
// rendered by name from the send's props. Validated per template: only that
// template's fields and slots, and its required slots kept. Pure and
// client-bundle-safe, like the journey schema it builds on.

export const SLOT_NAME_RE = /^[a-z][a-z0-9-]{0,39}$/;

export const slotBlockSchema = z.object({
  type: z.literal('slot'),
  name: z.string().regex(SLOT_NAME_RE, 'a slot name is lowercase letters, numbers and dashes'),
});

export type SlotBlock = z.infer<typeof slotBlockSchema>;

export const templateBlockSchema = z.discriminatedUnion('type', [
  ...basicBlockSchemas,
  slotBlockSchema,
]);

export type TemplateBlock = z.infer<typeof templateBlockSchema>;

/** The background is left to the email (see TemplateMeta.autoBackground). */
export const AUTO_BACKGROUND = 'auto';

export const templateContentSchema = z.object({
  /** A photo, an uploaded image, or "auto" where the template offers it. */
  background: z.union([emailBackgroundSchema, z.literal(AUTO_BACKGROUND)]).default('clouds'),
  /** Unset means Pyre's logo. */
  logo: emailLogoSchema.optional(),
  blocks: z.array(templateBlockSchema).max(60),
});

export type TemplateContent = z.infer<typeof templateContentSchema>;

export const templateDocSchema = z.object({
  subject: z.string().trim().min(1, 'The email needs a subject line.').max(400),
  /** The inbox preview line. */
  preheader: z.string().max(400).default(''),
  content: templateContentSchema,
});

export type TemplateDoc = z.infer<typeof templateDocSchema>;
export type TemplateDocInput = z.input<typeof templateDocSchema>;

/** The doc as the block helpers read it (subject, preview, blocks). */
export function fillableDoc(doc: TemplateDoc) {
  return { subject: doc.subject, preview: doc.preheader, blocks: doc.content.blocks };
}

/**
 * What the schema can't see, for one template: fields it doesn't have,
 * conditions that don't close, sections it doesn't have or that were
 * removed, and an "auto" background it doesn't offer.
 */
export function templateProblems(meta: TemplateMeta, doc: TemplateDoc): string[] {
  const problems: string[] = [];
  const known = Object.keys(meta.fields);
  const strings = contentStrings(fillableDoc(doc));

  const unknown = new Set<string>();
  for (const text of strings) {
    const error = conditionalError(text);
    if (error) problems.push(`"${text.slice(0, 60)}": ${error}`);
    for (const { key } of tokensIn(withoutConditionTags(text)))
      if (!known.includes(key)) unknown.add(key);
    for (const key of conditionFields(text)) if (!known.includes(key)) unknown.add(key);
  }
  if (unknown.size > 0) {
    problems.push(
      `Unknown field${unknown.size === 1 ? '' : 's'}: ${[...unknown].map((k) => `{{${k}}}`).join(', ')}. This email can use: ${known.join(', ')}`
    );
  }

  const slots = meta.slots ?? {};
  const used = doc.content.blocks.flatMap((b) => (b.type === 'slot' ? [b.name] : []));
  const seen = new Set<string>();
  for (const name of used) {
    if (!slots[name]) problems.push(`This email has no section called "${name}"`);
    else if (seen.has(name)) problems.push(`The ${slots[name].label} section appears twice`);
    seen.add(name);
  }
  for (const [name, slot] of Object.entries(slots)) {
    if (slot.required && !seen.has(name)) {
      problems.push(`The ${slot.label} section can't be removed; move it instead`);
    }
  }

  if (doc.content.background === AUTO_BACKGROUND && !meta.autoBackground) {
    problems.push('This email has no automatic background; pick a photo');
  }
  return problems;
}

/** The schema for one template's words, with its fields and required slots enforced. */
export function templateDocSchemaFor(key: EditableTemplateKey) {
  const meta = TEMPLATE_CATALOG[key];
  return templateDocSchema.superRefine((doc, ctx) => {
    for (const message of templateProblems(meta, doc)) {
      ctx.addIssue({ code: 'custom', message });
    }
  });
}

/** A parse result as one line per issue, for the API and the suggestion parser. */
export function parseTemplateDoc(
  key: EditableTemplateKey,
  raw: unknown
): { ok: true; doc: TemplateDoc } | { ok: false; issues: string[] } {
  const parsed = templateDocSchemaFor(key).safeParse(raw);
  if (parsed.success) return { ok: true, doc: parsed.data };
  return {
    ok: false,
    issues: parsed.error.issues.map(
      (i) => `${i.path.length > 0 ? `${i.path.map(String).join('.')}: ` : ''}${i.message}`
    ),
  };
}
