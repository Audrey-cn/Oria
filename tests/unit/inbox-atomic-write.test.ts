import { beforeEach, describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';

const harness = vi.hoisted(() => ({
  existsSync: vi.fn(),
  mkdirSync: vi.fn(),
  readFileSync: vi.fn(),
  writeFileSync: vi.fn(),
  renameSync: vi.fn(),
  unlinkSync: vi.fn(),
  randomUUID: vi.fn(),
}));

vi.mock('electron', () => ({ app: { getPath: () => '/durable-user-data' } }));
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  const patched = {
    ...actual,
    existsSync: harness.existsSync,
    mkdirSync: harness.mkdirSync,
    readFileSync: harness.readFileSync,
    writeFileSync: harness.writeFileSync,
    renameSync: harness.renameSync,
    unlinkSync: harness.unlinkSync,
  };
  return { ...patched, default: patched };
});
vi.mock('crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('crypto')>();
  const patched = { ...actual, randomUUID: harness.randomUUID };
  return { ...patched, default: patched };
});

import { addInboxItem } from '@electron/modules/inbox/service';

describe('inbox atomic persistence', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    harness.existsSync.mockReturnValue(false);
    harness.randomUUID
      .mockReturnValueOnce('item-id')
      .mockReturnValueOnce('event-id')
      .mockReturnValueOnce('write-id');
  });

  it('commits a complete temporary file with an atomic rename', () => {
    addInboxItem({ type: 'update-available', title: 'Update', description: 'Ready' });

    expect(harness.writeFileSync).toHaveBeenCalledWith(
      join('/durable-user-data', `inbox.json.${process.pid}.write-id.tmp`),
      expect.stringContaining('"eventId": "inbox:event-id"'),
      'utf-8'
    );
    expect(harness.renameSync).toHaveBeenCalledWith(
      join('/durable-user-data', `inbox.json.${process.pid}.write-id.tmp`),
      join('/durable-user-data', 'inbox.json')
    );
  });
});
