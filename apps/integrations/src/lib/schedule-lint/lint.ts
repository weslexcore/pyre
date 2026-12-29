// The schedule lint, as a pure function: feed and rules in, report out. The
// job, the admin page's preview, and the tests all call this; only the job
// and the route touch the clock, Redis, Supabase, and email.

import { createHash } from 'node:crypto';
import type { MomenceEvent } from '@/lib/momence-events';
import { type FeedWindow, horizonOf, normalizeFeed } from './feed';
import { defaultRules } from './registry';
import { definitionFor, severityFor } from './rules';
import type { Finding, LintReport, RuleInstance, Severity } from './types';

const SEVERITY_ORDER: Record<Severity, number> = { cancel: 0, fix: 1, notice: 2 };

/**
 * Twelve hex characters of the sorted finding keys. Two runs that found the
 * same problems produce the same digest whatever order the feed came in,
 * which is what lets the send log tell "still the same list" from "new".
 */
export function digestOf(findings: Pick<Finding, 'key'>[]): string {
  const keys = [...new Set(findings.map((f) => f.key))].sort();
  return createHash('sha1').update(keys.join('\n')).digest('hex').slice(0, 12);
}

/**
 * `resolvedKeys` are the findings an admin has already called fine (see the
 * schedule_lint_resolutions migration). They are computed like any other —
 * a rule never knows it is being second-guessed — and then split off, so
 * they leave the email and the digest but stay visible on the page.
 */
export function runLint(
  events: MomenceEvent[],
  window: FeedWindow,
  rules: RuleInstance[] = defaultRules(),
  resolvedKeys: ReadonlySet<string> = new Set()
): LintReport {
  const sessions = normalizeFeed(events, window);
  const horizon = horizonOf(window);
  const ctx = { now: window.now, horizon };

  const findings: Finding[] = [];
  for (const rule of rules) {
    if (!rule.enabled) continue;
    const def = definitionFor(rule.kind);
    if (!def) continue;
    for (const f of def.run(sessions, ctx, rule.params)) {
      findings.push({
        ...f,
        severity: severityFor(rule.params, f.severity),
        // Two custom rules of one kind must not share keys; built-ins are
        // singletons and keep their bare keys.
        key: rule.builtIn ? f.key : `${rule.id}:${f.key}`,
        ruleId: rule.id,
        ruleLabel: rule.label,
      });
    }
  }

  findings.sort(
    (a, b) =>
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      Date.parse(a.session?.startsAt ?? a.context?.startsAt ?? '') -
        Date.parse(b.session?.startsAt ?? b.context?.startsAt ?? '') ||
      a.key.localeCompare(b.key)
  );

  const open = findings.filter((f) => !resolvedKeys.has(f.key));
  return {
    horizonStart: horizon.start,
    horizonEnd: horizon.end,
    findings: open,
    resolved: findings.filter((f) => resolvedKeys.has(f.key)),
    // Built from the open list alone: resolving the last item has to read as
    // "nothing to report", and resolving one of five as a changed list.
    digest: digestOf(open),
  };
}

/** Findings per rule instance and per severity, for the tick summary and the page. */
export function countFindings(findings: Finding[]): {
  byRule: Record<string, number>;
  bySeverity: Record<Severity, number>;
} {
  const byRule: Record<string, number> = {};
  const bySeverity: Record<Severity, number> = { cancel: 0, fix: 0, notice: 0 };
  for (const f of findings) {
    byRule[f.ruleId] = (byRule[f.ruleId] ?? 0) + 1;
    bySeverity[f.severity] += 1;
  }
  return { byRule, bySeverity };
}
