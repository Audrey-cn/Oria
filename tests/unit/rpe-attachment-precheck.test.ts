import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { createRpeWorkflowService } from '../../electron/modules/rpe-workflow/service';
import { precheckLocalAttachment } from '../../electron/modules/rpe-workflow/attachment-precheck';

it('resolves a bound workbook against its workspace and distinguishes removal from deletion', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'oria-rpe-attachment-'));
  const inputPath = 'input.xlsx';
  const absolute = path.join(workspace, inputPath);
  try {
    await writeFile(absolute, 'test workbook');
    await expect(precheckLocalAttachment(workspace, inputPath, false)).resolves.toBe('ready');
    await expect(precheckLocalAttachment(workspace, absolute, true)).resolves.toBe('removed_in_ui');
    await rm(absolute);
    await expect(precheckLocalAttachment(workspace, inputPath, false)).resolves.toBe(
      'missing_on_disk'
    );
    await expect(precheckLocalAttachment(workspace, inputPath, true)).resolves.toBe(
      'removed_in_ui'
    );
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

it('checks the Host-bound input without launching the confirmed operation', async () => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'oria-rpe-attachment-'));
  const runHostCommand = vi.fn(async (_args: string[]) => ({
    operation_id: 'operation-1',
    status: 'confirmed',
    host_context: { workspace },
    draft: { execution: { input_path: 'removed.xlsx' } },
  }));
  try {
    const service = createRpeWorkflowService({
      runner: { runHostCommand },
      dbPath: path.join(workspace, 'host.db'),
      bundledOriaCoreVersion: 'test',
    });
    await expect(service.precheckAttachment(37, 'operation-1', false)).resolves.toBe(
      'missing_on_disk'
    );
    expect(runHostCommand.mock.calls.map(([args]) => args[0])).toEqual(['show']);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});
