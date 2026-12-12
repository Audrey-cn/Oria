import { describe, expect, it } from 'vitest';
import { findRetiredRuntimeReferences } from './helpers/retired-runtime-guard';

describe('retired runtime AST guard', () => {
  it.each([
    ["import '@cline/core';", '@cline/core'],
    ["import type { AgentTool } from '@cline/shared';", '@cline/shared'],
    ["import '@cline/agents';", '@cline/agents'],
    ["export { Agent } from '@cline/agents';", '@cline/agents'],
    ["void import('@cline/' + 'llms');", '@cline/llms'],
    ['const source = `cline-sdk`;', 'cline-sdk'],
    ["const runtime = `@cline/${'agents'}`;", '@cline/agents'],
    ["require(['@cline', 'agents'].join('/'));", '@cline/agents'],
  ])('detects statically recoverable retired reference: %s', (source, expected) => {
    const findings = findRetiredRuntimeReferences('electron/example.ts', source);

    expect(findings.map((finding) => finding.reference)).toContain(expected);
  });

  it('allows only the exact legacy hydration comparison in its named normalizer', () => {
    const legalMigration = `
      function normalizeLegacyMessageSource(row: { source?: string }) {
        return row.source === 'cline-sdk' ? { ...row, source: 'newcc-native' } : row;
      }
    `;

    expect(
      findRetiredRuntimeReferences('electron/services/message-normalization.ts', legalMigration)
    ).toEqual([]);
  });

  it('does not grant a file-wide exemption to other legacy literals', () => {
    const illegalMigrationFile = `
      function normalizeLegacyMessageSource(row: { source?: string }) {
        return row.source === 'cline-sdk' ? { ...row, source: 'newcc-native' } : row;
      }
      export const leakedSource = 'cline-sdk';
    `;

    expect(
      findRetiredRuntimeReferences(
        'electron/services/message-normalization.ts',
        illegalMigrationFile
      ).map((finding) => finding.reference)
    ).toEqual(['cline-sdk']);
  });

  it('resolves a readonly const prefix used by binary concatenation', () => {
    const source = `
      const prefix = '@cline';
      void import(prefix + '/agents');
    `;

    expect(
      findRetiredRuntimeReferences('electron/example.ts', source).map(
        (finding) => finding.reference
      )
    ).toContain('@cline/agents');
  });

  it('resolves a readonly const suffix used in a template expression', () => {
    const source = `
      const suffix = 'llms';
      const runtime = \`@cline/\${suffix}\`;
    `;

    expect(
      findRetiredRuntimeReferences('electron/example.ts', source).map(
        (finding) => finding.reference
      )
    ).toContain('@cline/llms');
  });

  it('resolves a readonly const array used by join', () => {
    const source = `
      const parts = ['@cline', 'agents'];
      require(parts.join('/'));
    `;

    expect(
      findRetiredRuntimeReferences('electron/example.ts', source).map(
        (finding) => finding.reference
      )
    ).toContain('@cline/agents');
  });

  it('reports a second otherwise-valid legacy comparison in the normalizer', () => {
    const duplicateMigration = `
      function normalizeLegacyMessageSource(row: { source?: string }) {
        const first = row.source === 'cline-sdk';
        const second = row.source === 'cline-sdk';
        return first || second ? { ...row, source: 'newcc-native' } : row;
      }
    `;

    expect(
      findRetiredRuntimeReferences(
        'electron/services/message-normalization.ts',
        duplicateMigration
      ).map((finding) => finding.reference)
    ).toEqual(['cline-sdk']);
  });
});
