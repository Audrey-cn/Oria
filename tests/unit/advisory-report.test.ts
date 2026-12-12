import { describe, expect, it } from 'vitest';
import {
  normalizeAdvisoryReport,
  renderAdvisoryEvidence,
} from '../../electron/modules/agent-bridge/advisory/report';

describe('advisory report normalization', () => {
  it('keeps only the supported structured report fields', () => {
    const report = normalizeAdvisoryReport(
      'codex',
      JSON.stringify({
        summary: 'A race is possible.',
        findings: [
          {
            title: 'Unprotected update',
            detail: 'Two callers can write the same record.',
            evidence: [{ path: 'src/store.ts', line: 42, note: 'Write follows stale read.' }],
            confidence: 'high',
            privateReasoning: 'discard me',
          },
        ],
        privateReasoning: 'discard me too',
      })
    );

    expect(report).toMatchObject({
      agentId: 'codex',
      status: 'completed',
      summary: 'A race is possible.',
      findings: [{ title: 'Unprotected update', confidence: 'high' }],
    });
    expect(JSON.stringify(report)).not.toContain('privateReasoning');
  });

  it('turns plain CLI output into one untrusted finding', () => {
    expect(normalizeAdvisoryReport('claude-code', 'Check src/main.ts')).toMatchObject({
      summary: 'Claude CLI returned an advisory report.',
      findings: [{ title: 'Adviser report', detail: 'Check src/main.ts' }],
    });
  });

  it('caps normalized evidence at 32 KiB and preserves a truncation notice', () => {
    const report = normalizeAdvisoryReport('codex', 'x'.repeat(40 * 1024));
    const rendered = renderAdvisoryEvidence(report);

    expect(Buffer.byteLength(rendered, 'utf8')).toBeLessThanOrEqual(32 * 1024);
    expect(rendered).toContain('truncated');
    expect(report.truncated).toBe(true);
  });
});
