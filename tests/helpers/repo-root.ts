import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Resolve the repository root from a unit test's `import.meta.url`.
 *
 * Vitest/Vite may rewrite `import.meta.url` to a virtual `/@fs/<abs>` path when
 * serving files under coverage or the vmThreads pool. `fileURLToPath('../../')`
 * then yields `<repo>/@fs/<repo>/`, and `fs` reads fail with ENOENT. Strip the
 * injected `@fs` segment (and prefer `process.cwd()` when it is the package root)
 * so source-contract tests stay stable in CI.
 */
export function resolveRepoRoot(importMetaUrl: string): string {
  const cwd = path.resolve(process.cwd());
  if (existsSync(path.join(cwd, 'package.json'))) {
    return cwd;
  }

  let fromMeta = fileURLToPath(new URL('../../', importMetaUrl));
  const marker = `${path.sep}@fs${path.sep}`;
  const idx = fromMeta.indexOf(marker);
  if (idx !== -1) {
    fromMeta = `${path.sep}${fromMeta.slice(idx + marker.length)}`;
  }
  return path.resolve(fromMeta);
}
