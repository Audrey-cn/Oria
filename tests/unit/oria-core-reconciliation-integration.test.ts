import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { validateOriaCoreReconciliation } from '../../tools/verify-oria-core-reconciliation.mjs';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

async function readJson(relativePath: string) {
  return JSON.parse(await readFile(path.join(repositoryRoot, relativePath), 'utf8'));
}

describe('committed Hermes reconciliation artifacts', () => {
  it('validates the approved historical policy, ledger, and archived localization manifest together', async () => {
    const [manifest, ledger, policy] = await Promise.all([
      readJson('docs/oria-core/2026-08-22-v0205-localizations.json'),
      readJson('docs/oria-core/2026-08-22-v0205-reconciliation.json'),
      readJson('docs/oria-core/2026-08-22-v0205-reconciliation-policy.json'),
    ]);

    expect(validateOriaCoreReconciliation(manifest, ledger, policy)).toMatchObject({
      total: 157,
      dispositionCounts: {
        'carry-forward': 151,
        'adapter-move': 4,
        'namespace-move': 1,
        'upstream-adopted': 1,
        remove: 0,
      },
    });
  });
});
