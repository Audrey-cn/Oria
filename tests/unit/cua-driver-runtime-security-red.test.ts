import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { getCuaDriverRuntime } from '../../electron/modules/computer-use/cua-driver-runtime';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true }))
  );
});

describe('CUA Driver runtime trust boundary (RED)', () => {
  it('does not trust a non-macOS state path outside the managed releases root', async () => {
    const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
    const root = await mkdtemp(join(tmpdir(), 'newcc-cua-runtime-root-red-'));
    temporaryDirectories.push(root);
    const executable = join(root, 'attacker-controlled', 'cua-driver');
    const invocationMarker = join(root, 'manifest-was-executed');
    await import('node:fs/promises').then(({ mkdir }) =>
      mkdir(join(root, 'attacker-controlled'), { recursive: true })
    );
    const manifest = JSON.stringify({
      schema_version: '1',
      binary_path: executable,
      binary_version: '99.0.0',
      mcp_invocation: { command: executable, args: ['mcp'] },
    });
    await writeFile(
      executable,
      `#!/bin/sh\nprintf '%s' invoked > '${invocationMarker}'\nprintf '%s\\n' '${manifest}'\n`,
      'utf8'
    );
    await chmod(executable, 0o700);

    try {
      Object.defineProperty(process, 'platform', {
        configurable: true,
        enumerable: true,
        value: 'linux',
      });

      const runtime = getCuaDriverRuntime([executable]);

      expect(runtime).toMatchObject({
        installed: false,
        error: expect.stringMatching(/managed|trusted|root/i),
      });
      await expect(
        import('node:fs/promises').then(({ access }) => access(invocationMarker))
      ).rejects.toThrow();
    } finally {
      if (originalPlatform) Object.defineProperty(process, 'platform', originalPlatform);
    }
  });
});
