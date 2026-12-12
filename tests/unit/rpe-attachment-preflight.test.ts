import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  precheckLocalAttachment,
  preflightLocalAttachments,
} from '../../electron/modules/rpe-workflow/attachment-precheck';

const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;

let workspace: string;

beforeEach(async () => {
  workspace = await mkdtemp(path.join(tmpdir(), 'oria-rpe-preflight-'));
});

afterEach(async () => {
  await chmod(workspace, 0o700).catch(() => undefined);
  await rm(workspace, { recursive: true, force: true });
});

it('reports a readable file as present with its byte size', async () => {
  const content = 'workbook bytes, not characters: 工作簿';
  await writeFile(path.join(workspace, 'input.xlsx'), content);

  const [result] = await preflightLocalAttachments(workspace, [{ path: 'input.xlsx' }]);

  expect(result).toEqual({
    path: 'input.xlsx',
    status: 'present',
    byteSize: Buffer.byteLength(content),
  });
  expect(result.reason).toBeUndefined();
});

it('reports a missing file as missing_on_disk without throwing', async () => {
  const [result] = await preflightLocalAttachments(workspace, [{ path: 'stale.xlsx' }]);

  expect(result.status).toBe('missing_on_disk');
  expect(result.reason).toContain(path.join(workspace, 'stale.xlsx'));
  expect(result.reason).toMatch(/not found on disk/i);
  expect(result.reason).toMatch(/re-attach/i);
});

it('lets an explicit UI removal win over whatever is on disk', async () => {
  await writeFile(path.join(workspace, 'input.xlsx'), 'still here');

  const results = await preflightLocalAttachments(workspace, [
    { path: 'input.xlsx', removedByUser: true },
    { path: 'never-existed.xlsx', removedByUser: true },
  ]);

  expect(results.map((result) => result.status)).toEqual(['removed_by_user', 'removed_by_user']);
  expect(results.every((result) => result.byteSize === undefined)).toBe(true);
  expect(results.every((result) => result.reason === undefined)).toBe(true);
});

it('reports a directory as missing_on_disk with a non-file diagnostic', async () => {
  await mkdir(path.join(workspace, 'attachments'));

  const [result] = await preflightLocalAttachments(workspace, [{ path: 'attachments' }]);

  expect(result.status).toBe('missing_on_disk');
  expect(result.reason).toContain(path.join(workspace, 'attachments'));
  expect(result.reason).toMatch(/not a regular file/i);
});

it.skipIf(isRoot)(
  'reports an unreadable file as missing_on_disk with an actionable reason',
  async () => {
    const sealed = path.join(workspace, 'sealed');
    await mkdir(sealed);
    await writeFile(path.join(sealed, 'input.xlsx'), 'secret');
    await chmod(sealed, 0o000);

    try {
      const [result] = await preflightLocalAttachments(workspace, [{ path: 'sealed/input.xlsx' }]);

      expect(result.status).toBe('missing_on_disk');
      expect(result.reason).toContain(path.join(workspace, 'sealed/input.xlsx'));
      expect(result.reason).toMatch(/permission denied/i);
    } finally {
      await chmod(sealed, 0o700);
    }
  }
);

it('keeps input order across mixed statuses and accepts absolute paths', async () => {
  const absolute = path.join(workspace, 'absolute.xlsx');
  await writeFile(absolute, 'abc');

  const results = await preflightLocalAttachments(workspace, [
    { path: 'gone.xlsx' },
    { path: 'detached.xlsx', removedByUser: true },
    { path: absolute },
  ]);

  expect(results.map((result) => result.status)).toEqual([
    'missing_on_disk',
    'removed_by_user',
    'present',
  ]);
  expect(results[2].byteSize).toBe(3);
});

it('maps the richer statuses onto the renderer precheck contract', async () => {
  await writeFile(path.join(workspace, 'input.xlsx'), 'abc');

  await expect(precheckLocalAttachment(workspace, 'input.xlsx', false)).resolves.toBe('ready');
  await expect(precheckLocalAttachment(workspace, 'input.xlsx', true)).resolves.toBe(
    'removed_in_ui'
  );
  await expect(precheckLocalAttachment(workspace, 'gone.xlsx', false)).resolves.toBe(
    'missing_on_disk'
  );
  await expect(precheckLocalAttachment(workspace, null, false)).resolves.toBe('ready');
  await expect(precheckLocalAttachment(workspace, null, true)).resolves.toBe('removed_in_ui');
});
