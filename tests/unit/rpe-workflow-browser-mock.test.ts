import { beforeEach, describe, expect, it } from 'vitest';
import { createMockApi } from '../../src/dev/mock-data/handlers';
import { readState } from '../../src/dev/mock-data/state';

beforeEach(() => localStorage.clear());

describe('RPE browser preview metadata', () => {
  it('defaults on and advertises sample contracts without claiming Host availability', async () => {
    const api = createMockApi(readState()).rpeWorkflow;
    await expect(api.getStatus()).resolves.toMatchObject({
      enabled: true,
      available: false,
      reason: 'RPE Host is unavailable in browser preview.',
      rpeHostVersion: null,
      capabilities: {
        contracts: [
          'tabular.deduplicate',
          'json.normalize',
          'xlsx.inspect',
          'tabular.filter',
          'json.patch',
          'env.patch',
          'sqlite.query_export',
        ],
        sandboxBackend: 'macos-sandbox-exec',
        mcpStdio: true,
        automaticConfirmation: false,
        automaticExecution: false,
        trustedConfirmationRequired: true,
      },
    });
    await expect(
      api.startTask({ raw: 'Inspect workbook', sessionId: 'preview', workspace: '/work' })
    ).rejects.toThrow('RPE Host is unavailable in browser preview.');
  });

  it('retains an explicit preview opt-out on subsequent status reads', async () => {
    const api = createMockApi(readState()).rpeWorkflow;
    await expect(api.setEnabled({ enabled: false })).resolves.toMatchObject({ enabled: false });
    await expect(api.getStatus()).resolves.toMatchObject({ enabled: false, available: false });
  });
});
