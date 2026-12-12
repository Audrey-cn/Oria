import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const repoRoot = resolve(__dirname, '../..');
const sharedContractPath = resolve(repoRoot, 'src/shared/types/advisory.ts');
const typeContractFixturePath = resolve(
  repoRoot,
  'tests/fixtures/type-contracts/advisory-types.ts'
);

describe('advisory renderer type ownership', () => {
  it('keeps the desktop bridge compatibility exports identical to the shared contract', () => {
    const program = ts.createProgram({
      rootNames: [typeContractFixturePath],
      options: {
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler,
        noEmit: true,
        skipLibCheck: true,
        strict: true,
        target: ts.ScriptTarget.ES2022,
        types: ['vite/client'],
      },
    });
    const diagnostics = ts
      .getPreEmitDiagnostics(program)
      .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));

    expect(diagnostics).toEqual([]);
  });

  it('owns advisory DTOs in shared types', () => {
    expect(existsSync(sharedContractPath)).toBe(true);
  });
});
