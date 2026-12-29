#!/usr/bin/env node
// Runs specs over and over with no retries, the way a new or changed test has
// to survive before it is merged (docs/e2e-testing.md). From an app:
//
//   yarn e2e:stress e2e/boards.spec.ts          20 times on each device
//   yarn e2e:stress --repeat 3 --changed <ref>  the specs changed since <ref>
//
// Anything after `--` goes to Playwright (-- --project=mobile-safari).

import { execFileSync, spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const split = args.indexOf('--');
const extra = split === -1 ? [] : args.splice(split).slice(1);

const option = (name) => {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args.splice(at, 2)[1];
};
const repeat = option('--repeat') ?? '20';
const since = option('--changed');

let specs = args;
if (since) {
  // Relative to the app; added, copied, modified and renamed files.
  specs = execFileSync(
    'git',
    ['diff', '--name-only', '--relative', '--diff-filter=ACMR', `${since}...HEAD`, '--', 'e2e'],
    { encoding: 'utf8' }
  )
    .split('\n')
    .filter((file) => file.endsWith('.spec.ts'));
  if (specs.length === 0) {
    console.log('No spec changed; nothing to repeat.');
    process.exit(0);
  }
}
if (specs.length === 0) {
  console.error(
    'usage: e2e:stress [--repeat n] <spec...> | --changed <ref> [-- playwright options]'
  );
  process.exit(2);
}

console.log(`Each test ${repeat} times on each device:\n  ${specs.join('\n  ')}`);
const { status } = spawnSync(
  'yarn',
  // Anchored: a bare name is a substring match (access.spec.ts, api-access.spec.ts).
  [
    'playwright',
    'test',
    ...specs.map((spec) => `/${spec}$`),
    `--repeat-each=${repeat}`,
    '--retries=0',
    ...extra,
  ],
  { stdio: 'inherit', env: { ...process.env, E2E_STRESS: '1' } }
);
process.exit(status ?? 1);
