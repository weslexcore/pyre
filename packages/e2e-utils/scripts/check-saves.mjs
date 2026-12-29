#!/usr/bin/env node
// After a full e2e run: every endpoint that saves something was used, and
// answered yes, in at least one test. The test server notes them as they
// happen (serve-build.mjs), so this is what ran, not what a list says.
//
//   yarn workspace @pyre/integrations e2e:saves      (from CI, after test:e2e)
//
// An endpoint with no test goes in the app's e2e/untested-saves.json with the
// reason. An entry that has gained a test has to come out again.

import { readdirSync, readFileSync, statSync } from 'node:fs';

const API = 'src/pages/api/';
const LOG = '.vercel/output/e2e-saves.log';
const EXCEPTIONS = 'e2e/untested-saves.json';

if (!statSync(LOG, { throwIfNoEntry: false })?.size) {
  console.error(`No ${LOG}. Run the whole suite first (yarn test:e2e), against the build.`);
  process.exit(2);
}

/** Every "METHOD /api/route" on disk that isn't a GET, fixed paths before [params]. */
const endpoints = readdirSync(API, { recursive: true })
  .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
  .flatMap((file) => {
    const source = readFileSync(API + file, 'utf8');
    const route = `/api/${file.replace(/(\/index)?\.ts$/, '')}`;
    const pattern = new RegExp(
      `^${route
        .replace(/\./g, '\\.')
        .replace(/\[\\\.\\\.\\\.\w+\]/g, '.+')
        .replace(/\[\w+\]/g, '[^/]+')}/?$`
    );
    return ['POST', 'PUT', 'PATCH', 'DELETE']
      .filter((method) =>
        new RegExp(
          `export (const|(async )?function) ${method}\\b|export \\{[^}]*\\b${method}\\b`
        ).test(source)
      )
      .map((method) => ({ name: `${method} ${route}`, method, pattern }));
  })
  .sort((a, b) => a.name.split('[').length - b.name.split('[').length);

const used = new Set();
for (const line of new Set(readFileSync(LOG, 'utf8').split('\n').filter(Boolean))) {
  const [method, path] = line.split(' ');
  const endpoint = endpoints.find((e) => e.method === method && e.pattern.test(path));
  if (endpoint) used.add(endpoint.name);
}

const exceptions = JSON.parse(readFileSync(EXCEPTIONS, 'utf8'));
const names = endpoints.map((e) => e.name);
const untested = names.filter((name) => !used.has(name) && !exceptions[name]).sort();
const tested = Object.keys(exceptions).filter((name) => used.has(name));
const gone = Object.keys(exceptions).filter((name) => !names.includes(name));

const report = (title, list) => {
  if (list.length > 0) console.error(`${title}\n${list.map((name) => `  ${name}`).join('\n')}\n`);
};
report('Saves something, and no test does it (docs/e2e-testing.md, "Anything that saves"):', untested);
report(`Tested now, so take it out of ${EXCEPTIONS}:`, tested);
report(`No longer exists, so take it out of ${EXCEPTIONS}:`, gone);
if (untested.length + tested.length + gone.length > 0) process.exit(1);
console.log(
  `${used.size} of ${names.length} endpoints that save something were used by a test; the rest are in ${EXCEPTIONS}.`
);
