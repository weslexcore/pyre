# Plan: move the coded email templates into the database

Status: built 2026-12-16 (steps 1-7). Step 8, deleting the old components, is
still to do. Migration `20261216170919_email_templates.sql` (tables, seed,
suggestion kind) applies on merge.

What was built, where it differs from the plan below:

- `src/lib/email/templates/`: the catalog (each template's label, group,
  fields and slots), the doc schema and its checks, the conditionals, the
  store (30-second cache, compare-and-swap saves), and the renderer.
  `composeEmail()` pre-renders the stored words and falls back to the code
  component on any load, parse or render error. It logs
  `[Email] template fallback` when it does.
- Conditional copy uses `{{#if field}}...{{else}}...{{/if}}`, which can be
  nested, so one subject field covers both the conditional and the plain
  case. Yes/no props are `flag` fields, set when true.
- Filled values never meet the Markdown parser: they are held as
  placeholders and put back after parsing, so a staff note or an email
  address reads as written and is never turned into a link.
- Templates keep their links as given: no UTM tagging.
- Staff templates are saved, and their suggestions approved, by admins only
  (`canEditTemplate`).
- Price Rule warnings are shown on the five partner and referral templates.
- `seed.test.tsx` renders every seeded row, and 27 variants that cover each
  branch, against the old components. It compares the subject, the plain
  text and every link address.

## Why

Pyre Agent can read every email template and suggest changes to journeys,
newsletters and campaigns (`lib/pyre-agent/reads/`, `lib/suggestions/kinds/`).
It can't suggest changes to the other emails the app sends. Their words are
React Email components in code (`src/emails/registry.ts`), so a copy change
needs a developer. This plan makes them editable at `/admin/email-templates`
and lets Pyre Agent suggest edits to them, like journeys.

## Scope

**In scope:** 21 registry keys, in `src/emails/templates/*.tsx` and
`src/emails/components/ConfirmationEmail.tsx`:

- **Customers:** `confirmation`, `partner-verification-request`,
  `partner-verified`, `partner-denied`, `partner-reconciliation`,
  `partner-member-confirm`, `partner-member-verified`, `referral-redeemed`,
  `referral-reward-earned`, `lost-found-found`, `lost-found-claimed`
- **Staff:** `sub-request-notice`, `sub-open-notice`, `sub-claimed-notice`,
  `sub-swap-offer-notice`, `sub-swap-accepted-notice`, `weekly-shifts`,
  `shift-request-decision`, `hours-change-decision`, `incident-reported`,
  `schedule-lint`

Check which group each template belongs in when work starts.

**Excluded:**

- `journey` and `newsletter`: their content is already stored blocks, edited on
  their own pages.
- `pyre-agent-email` and `admin-message`: their bodies are written for each
  send.

## Approach

Reuse the block model the journey and newsletter editors share
(`blockContentSchema` in `src/lib/email/journeys/schema.ts`).

1. **Tables.** Create the migration with `yarn workspace @pyre/supabase new email_templates`.
   - `email_templates`: `key` (primary key, a registry key), `subject`,
     `preheader`, `content` (`blockContentSchema`, including background and
     logo), `revision`, `updated_by`, `updated_at`.
   - `email_template_revisions`, like `journey_revisions`.
   - Row-level security: the service role, plus
     `has_page('/admin/email-templates')`, with a separate policy for each
     operation.
2. **Merge fields per template.**
   - Each registry entry declares the fields it fills in, taken from its props,
     such as `{{partnerName}}` and `{{bookUrl}}`.
   - `unknownTokens` and `fillContent` (`src/lib/email/journeys/merge-fields.ts`)
     become generic over a list of fields.
3. **Slot blocks.**
   - A new `slot` block renders a coded section by name. Examples: the shift
     table in `WeeklyShifts`, the lint list in `ScheduleLint`, incident
     details, and the booking card in `ConfirmationEmail`.
   - The copy around a slot can be edited. A required slot can't be removed,
     and the schema enforces that.
4. **Rendering.**
   - A `TemplateEmail` component renders the stored blocks, using the same
     renderer as `JourneyEmail` and `NewsletterEmail`.
   - `sendTemplate()` (`src/lib/email/send.ts`) loads the row with a 30-second
     cache, as `loadJourneys` does.
   - **Fallback:** if a row is missing or doesn't parse, the existing code
     component is used, so transactional email never stops.
5. **Seed.**
   - A migration inserts today's copy for every key, translated by hand from
     each `.tsx`.
   - A test renders each seeded row and the old component with the template's
     `PreviewProps`, and checks that the plain text matches. That way the move
     changes no copy.
6. **Editor.**
   - `/admin/email-templates` gains an editor that reuses `BlockEditor` and the
     preview from the journey editor, plus revision history.
   - The live/whitelist gate stays as it is.
7. **Pyre Agent.** Follow the pattern of the journey kinds.
   - The `email_templates` read (`src/lib/pyre-agent/reads/email-templates.ts`)
     returns the stored blocks and revision.
   - Add an `email_template.edit` suggestion kind and a `suggest_template_edit`
     tool, made against the template's revision.
   - It is decided by holders of `/admin/email-templates`: add the kind to
     `EMAIL_KIND_PAGES` in `src/lib/suggestions/email-kinds.ts`.
   - Copy the checklist from `journey.edit`: the migration's kind check, the
     payload parser, a handler in `kinds/`, an editor in
     `components/admin/suggestions/emailEditors.tsx`, the agent tool, and the
     prompt.
8. **Later cleanup.** Delete the old components after a production cycle with
   no fallbacks.

## Risks and open questions

- **Staff notices are operational.** A bad edit to a sub request or swap
  notice could change what it means. Consider letting only admins edit the
  staff group.
- **Conditional subjects.** Some subjects depend on the data, like
  `confirmation`'s time label. They need either a small `{{#if}}` or two
  subject fields; decide when work starts.
- **Customer emails that must say certain things.** Partner discount and
  referral emails state terms that must match the Momence price rules, so
  editors may need a warning for those.

## Related

- How Pyre Agent reads and suggests journey, newsletter and campaign changes:
  `apps/agents/README.md` (Customer email)
- Event flows across the integrations app: `apps/integrations/docs/event-flows.md`
