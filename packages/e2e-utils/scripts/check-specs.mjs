#!/usr/bin/env node
// Refuses the things that make a spec flaky or let it stop testing without
// anyone noticing (docs/e2e-testing.md, "Never flaky"). Reads every
// apps/*/e2e/*.spec.ts; CI runs it on every PR (.github/workflows/checks.yml).
//
//   node packages/e2e-utils/scripts/check-specs.mjs

import { globSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '../../..');

const RULES = [
  [/\bwaitForTimeout\(/, 'a fixed wait: wait for what it is waiting on, or move page.clock'],
  [/=> setTimeout\(resolve|setTimeout\(r(es)?,/, 'a fixed wait: wait for what it is waiting on'],
  [/['"]networkidle['"]/, "'networkidle' is a guess: wait for the response or element you need"],
  [/\.toPass\(/, 'a retried block hides which step is unreliable: expect.poll the one that is'],
  [/\b(test|describe)\.(only|fixme)\(/, 'left behind while writing'],
  [/\btest\.skip\(\s*['"`]/, 'a switched-off test: fix it or delete it'],
  [/\bretries:/, 'retrying one spec hides its flake: find the cause'],
  [/from ['"]@playwright\/test['"]/, null],
];

const problems = [];
for (const file of globSync('apps/*/e2e/**/*.spec.ts', { cwd: ROOT }).sort()) {
  const source = readFileSync(resolve(ROOT, file), 'utf8');
  source.split('\n').forEach((line, index) => {
    for (const [pattern, why] of RULES) {
      if (!pattern.test(line)) continue;
      if (why) problems.push([file, index + 1, why]);
      else if (/import (?!type)\{[^}]*\b(test|expect)\b/.test(line)) {
        problems.push([file, index + 1, "import test and expect from the suite's own ./test"]);
      }
    }
  });
}

for (const [file, line, why] of problems) {
  const path = relative(process.cwd(), resolve(ROOT, file));
  console.error(
    process.env.GITHUB_ACTIONS
      ? `::error file=${file},line=${line}::${why} (docs/e2e-testing.md)`
      : `${path}:${line}  ${why}`
  );
}
if (problems.length > 0) {
  console.error(
    `\n${problems.length} problem(s). The rules and what to do instead: docs/e2e-testing.md`
  );
  process.exit(1);
}
console.log('No spec waits on a guess, retries itself or is switched off.');
