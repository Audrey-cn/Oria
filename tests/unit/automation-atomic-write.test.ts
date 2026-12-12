import { beforeEach, describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';

const fsMocks = vi.hoisted(() => ({
  writeFileSync: vi.fn(),
  renameSync: vi.fn(),
  unlinkSync: vi.fn(),
  existsSync: vi.fn(),
}));

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  const patched = {
    ...actual,
    existsSync: fsMocks.existsSync,
    readFileSync: vi.fn(),
    writeFileSync: fsMocks.writeFileSync,
    renameSync: fsMocks.renameSync,
    unlinkSync: fsMocks.unlinkSync,
  };
  return {
    ...patched,
    default: patched,
  };
});

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/newcc-automation-atomic-test' },
  BrowserWindow: { getAllWindows: () => [] },
}));

vi.mock('../../electron/shared/safe-command', () => ({
  validateSafeCommand: () => ({ valid: true }),
  runSafeCommand: vi.fn(),
}));

vi.mock('../../electron/modules/agent-bridge', () => ({
  agentBridgeService: { sendMessage: vi.fn() },
  subscribeAgentRunEvents: () => () => undefined,
}));

vi.mock('../../electron/modules/inbox/service', () => ({
  subscribeInboxStatusChange: () => () => undefined,
}));

vi.mock('chokidar', () => ({
  watch: () => ({ on: vi.fn(), close: vi.fn() }),
}));

import { automationService } from '../../electron/modules/automations/service';

describe('automation registry atomic persistence', () => {
  beforeEach(() => {
    fsMocks.writeFileSync.mockReset();
    fsMocks.renameSync.mockReset();
    fsMocks.unlinkSync.mockReset();
    fsMocks.existsSync.mockReset().mockReturnValue(false);
  });

  it('writes a same-directory temporary file before atomically replacing automations.json', async () => {
    await automationService.add({ name: 'Atomic save', command: 'echo ok' });

    expect(fsMocks.writeFileSync).toHaveBeenCalledTimes(1);
    const temporaryPath = String(fsMocks.writeFileSync.mock.calls[0][0]);
    expect(temporaryPath).toMatch(/automations\.json\..+\.tmp$/);
    expect(fsMocks.renameSync).toHaveBeenCalledWith(
      temporaryPath,
      join('/tmp/newcc-automation-atomic-test', 'automations.json')
    );
  });

  it('retries the same staged registry when a Windows reader briefly blocks replacement', async () => {
    fsMocks.renameSync.mockImplementationOnce(() => {
      throw Object.assign(new Error('registry in use'), { code: 'EPERM' });
    });
    vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }));
    try {
      await automationService.add({ name: 'Contended save', command: 'echo ok' });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(fsMocks.writeFileSync).toHaveBeenCalledTimes(1);
    expect(fsMocks.renameSync).toHaveBeenCalledTimes(2);
    expect(fsMocks.renameSync.mock.calls[1]).toEqual(fsMocks.renameSync.mock.calls[0]);
    expect(fsMocks.unlinkSync).not.toHaveBeenCalled();
  });

  it('removes a failed temporary write without replacing the previous registry', async () => {
    fsMocks.existsSync
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(true);
    fsMocks.renameSync.mockImplementationOnce(() => {
      throw new Error('rename failed');
    });

    await expect(
      automationService.add({ name: 'Failed atomic save', command: 'echo ok' })
    ).rejects.toThrow('rename failed');

    const temporaryPath = String(fsMocks.writeFileSync.mock.calls[0][0]);
    expect(fsMocks.unlinkSync).toHaveBeenCalledWith(temporaryPath);
    expect(fsMocks.writeFileSync).not.toHaveBeenCalledWith(
      join('/tmp/newcc-automation-atomic-test', 'automations.json'),
      expect.anything(),
      expect.anything()
    );
  });
});
