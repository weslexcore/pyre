// Which code a running mock server was started from. Playwright reuses a server
// it finds on the port (outside CI), and one left over from before a pull
// answers the old way: every test that reads its log then fails, for no reason
// it can name. So the readiness probe asks for this version by name, and a
// server started from other code does not answer it.

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE_SRC = dirname(fileURLToPath(import.meta.url));

/** `entry` and every file it imports by a relative path, and they do in turn. */
function withImports(entry: string, found = new Set<string>()): Set<string> {
  if (found.has(entry)) return found;
  found.add(entry);
  for (const [, path] of readFileSync(entry, 'utf8').matchAll(/from '(\.{1,2}\/[^']+)'/g)) {
    withImports(resolve(dirname(entry), `${path}.ts`), found);
  }
  return found;
}

/** A hash of the mock server at `entry` (its server.ts) and of this package. */
export function mockVersion(entry: string): string {
  const shared = (readdirSync(PACKAGE_SRC, { recursive: true }) as string[])
    .filter((file) => file.endsWith('.ts'))
    .map((file) => join(PACKAGE_SRC, file));
  const hash = createHash('sha256');
  for (const file of [...new Set([...withImports(entry), ...shared])].sort()) {
    hash.update(relative(PACKAGE_SRC, file)).update(readFileSync(file));
  }
  return hash.digest('hex').slice(0, 12);
}
