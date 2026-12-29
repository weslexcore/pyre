// Every rule kind the lint knows, built-in and custom. Adding a kind is
// adding a file here and a line below; the admin page renders its settings
// from `fields`, registry.ts validates against them, and the email prints
// whatever findings come back.

import type { ParamField, RuleKind, Severity } from '../types';
import { capacityOutlier } from './capacity-outlier';
import { draftSoon } from './draft-soon';
import { duplicate } from './duplicate';
import { durationVariants } from './duration-variants';
import { expectedCapacity } from './expected-capacity';
import { horizonShort } from './horizon-short';
import { openingHours } from './opening-hours';
import { requiredTag } from './required-tag';
import type { RuleDefinition } from './rule';
import { specialEventOverlap } from './special-event-overlap';
import { untagged } from './untagged';

export type { RuleContext, RuleDefinition, RuleFinding } from './rule';

const SEVERITY: ParamField = {
  key: 'severity',
  label: 'Report as',
  type: 'choice',
  options: [
    { value: 'fix', label: 'Fix' },
    { value: 'notice', label: 'Notice' },
  ],
  hint: 'Which list of the email its findings go in.',
};

/**
 * A rule whose severity an admin can change. `initial` is what the rule
 * reports on its own; runLint applies the saved choice. The overlap rule is
 * not one of these: its severity follows its list of types to cancel.
 */
// biome-ignore lint/suspicious/noExplicitAny: see DEFINITIONS
function adjustable(def: RuleDefinition<any>, initial: Severity): RuleDefinition<any> {
  return {
    ...def,
    defaults: { ...def.defaults, [SEVERITY.key]: initial },
    fields: [...def.fields, SEVERITY],
  };
}

/** The severity saved for a rule, or the finding's own when it has none. */
export const severityFor = (params: Record<string, unknown>, own: Severity): Severity =>
  params[SEVERITY.key] === 'fix' || params[SEVERITY.key] === 'notice'
    ? (params[SEVERITY.key] as Severity)
    : own;

// The built-ins in the order their findings are reported when severity ties.
// biome-ignore lint/suspicious/noExplicitAny: the registry erases each definition's params type; registry.ts re-validates against `fields`
export const DEFINITIONS: readonly RuleDefinition<any>[] = [
  specialEventOverlap,
  adjustable(untagged, 'fix'),
  adjustable(draftSoon, 'fix'),
  adjustable(duplicate, 'fix'),
  adjustable(capacityOutlier, 'notice'),
  adjustable(horizonShort, 'notice'),
  adjustable(openingHours, 'fix'),
  adjustable(requiredTag, 'fix'),
  adjustable(expectedCapacity, 'fix'),
  adjustable(durationVariants, 'fix'),
];

export const BUILT_IN_DEFINITIONS = DEFINITIONS.filter((d) => d.builtIn);
export const CUSTOM_DEFINITIONS = DEFINITIONS.filter((d) => !d.builtIn);

export function definitionFor(kind: string): RuleDefinition | undefined {
  return DEFINITIONS.find((d) => d.kind === kind);
}

export function isRuleKind(value: unknown): value is RuleKind {
  return typeof value === 'string' && DEFINITIONS.some((d) => d.kind === value);
}
