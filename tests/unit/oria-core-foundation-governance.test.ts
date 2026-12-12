import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

const read = (path: string) => readFile(path, 'utf8');

describe('Hermes-first governance', () => {
  it('supersedes the self-owned core boundary without erasing history', async () => {
    const oldAdr = await read('docs/decisions/0002-self-owned-core-oria-core-experience-parity.md');
    const permissionAdr = await read('docs/decisions/0009-unified-permission-engine.md');
    const newAdr = await read('docs/decisions/0010-oria-core-first-agent-runtime.md');

    expect(oldAdr).toContain('Superseded by ADR-0010');
    expect(permissionAdr).toContain('Superseded by ADR-0010 for Hermes-owned runtime operations');
    expect(newAdr).toContain('Hermes is the sole production Agent authority');
    expect(newAdr).toContain('No shadow runtime');
  });
});
