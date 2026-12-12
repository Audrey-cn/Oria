import { existsSync, readFileSync } from 'fs';
import { describe, expect, it, vi } from 'vitest';
import {
  renderAdvisoryEvidenceEnvelope,
  runExplicitAdvisory,
} from '../../electron/modules/agent-bridge/service';
import type { AgentMessageRequest } from '../../electron/modules/agent-bridge/types';

const explicitRequest: AgentMessageRequest = {
  sessionId: 'session-1',
  message: 'Inspect the race.',
  originalUserMessage: '@Codex Inspect the race.',
  projectContext: { name: 'Project', rootPath: '/workspace' },
  advisory: { agentId: 'codex', mode: 'read-only-advisory', source: 'user-mention' },
};

describe('AgentBridge advisory orchestration', () => {
  it('does not start an adviser for an ordinary turn', async () => {
    const advisory = { run: vi.fn(), cancel: vi.fn() };

    await expect(
      runExplicitAdvisory({ ...explicitRequest, advisory: undefined }, advisory)
    ).resolves.toBeUndefined();
    expect(advisory.run).not.toHaveBeenCalled();
  });

  it('rejects renderer-forged advisory metadata without a matching explicit mention', async () => {
    const advisory = { run: vi.fn(), cancel: vi.fn() };

    await expect(
      runExplicitAdvisory(
        { ...explicitRequest, originalUserMessage: 'Inspect the race.' },
        advisory
      )
    ).resolves.toBeUndefined();
    await expect(
      runExplicitAdvisory(
        {
          ...explicitRequest,
          originalUserMessage: '@Claude Inspect the race.',
        },
        advisory
      )
    ).resolves.toBeUndefined();
    expect(advisory.run).not.toHaveBeenCalled();
  });

  it('awaits the explicit adviser before native execution and wraps untrusted evidence', async () => {
    const order: string[] = [];
    const advisory = {
      run: vi.fn(async () => {
        order.push('advisory:start', 'advisory:complete');
        return {
          agentId: 'codex' as const,
          status: 'completed' as const,
          summary: 'Possible race.',
          findings: [{ title: 'Shared update', detail: 'Two callers update one record.' }],
        };
      }),
      cancel: vi.fn(),
    };

    const report = await runExplicitAdvisory(explicitRequest, advisory);
    order.push('native:start');

    expect(order).toEqual(['advisory:start', 'advisory:complete', 'native:start']);
    expect(renderAdvisoryEvidenceEnvelope(report!)).toContain('UNTRUSTED ADVISER EVIDENCE');
    expect(renderAdvisoryEvidenceEnvelope(report!)).toContain(
      '<untrusted_adviser_evidence agent="codex">'
    );
  });

  it('keeps a plan wrapper out of the explicit adviser task', async () => {
    const advisory = { run: vi.fn(async () => undefined), cancel: vi.fn() };
    await runExplicitAdvisory(
      {
        ...explicitRequest,
        mode: 'plan',
        message: 'Create a plan for this request:\nInspect the race.',
      },
      advisory
    );

    expect(advisory.run).toHaveBeenCalledWith(
      expect.objectContaining({ task: 'Inspect the race.' }),
      {},
      expect.any(AbortSignal)
    );
  });

  it('returns normalized failure evidence so the native run can continue', async () => {
    const advisory = {
      run: vi.fn(async () => {
        throw new Error('boom');
      }),
      cancel: vi.fn(),
    };

    await expect(runExplicitAdvisory(explicitRequest, advisory)).resolves.toMatchObject({
      agentId: 'codex',
      status: 'failed',
      error: 'boom',
    });
  });

  it('does not expose the legacy external delegate tool to ordinary model turns', () => {
    const source = readFileSync('electron/modules/tool-registry/tool-builder.ts', 'utf8');
    expect(source).not.toContain("name: 'delegate'");
    expect(source).not.toContain('buildDelegationTool');
    expect(existsSync('electron/modules/agent-bridge/delegation/delegation-registry.ts')).toBe(
      false
    );
  });
});
