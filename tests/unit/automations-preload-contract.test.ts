import { describe, expect, it, vi } from 'vitest';
import { createAutomationsApi } from '../../electron/preload-api/automations';

describe('automations preload unattended grant contract', () => {
  it('previews intent then confirms with only opaque preview id and expiry', async () => {
    const invoke = vi.fn(async (channel: string) =>
      channel === 'automations:list-unattended-grants' ? [] : { id: 'grant-1' }
    );
    const api = createAutomationsApi({
      invoke,
      on: vi.fn(),
      removeListener: vi.fn(),
    } as never);
    const expiresAt = '2026-08-03T00:00:00.000Z';

    await api.listUnattendedGrants('session-1', 'automation-1');
    await api.previewUnattended({
      automationId: 'automation-1',
      sessionId: 'session-1',
      capability: 'shell',
      expiresAt,
    });
    await api.grantUnattended({
      previewId: 'preview-1',
      expiresAt,
    });
    await api.revokeUnattended('grant-1', 'session-1');

    expect(invoke).toHaveBeenNthCalledWith(1, 'automations:list-unattended-grants', {
      sessionId: 'session-1',
      automationId: 'automation-1',
    });
    expect(invoke).toHaveBeenNthCalledWith(2, 'automations:preview-unattended', {
      automationId: 'automation-1',
      sessionId: 'session-1',
      capability: 'shell',
      expiresAt,
    });
    expect(invoke).toHaveBeenNthCalledWith(3, 'automations:grant-unattended', {
      previewId: 'preview-1',
      expiresAt,
    });
    expect(invoke).toHaveBeenNthCalledWith(4, 'automations:revoke-unattended', {
      grantId: 'grant-1',
      sessionId: 'session-1',
    });
    expect(JSON.stringify(invoke.mock.calls)).not.toContain('workspaceRoot');
    expect(JSON.stringify(invoke.mock.calls)).not.toContain('projectId');
  });
});
