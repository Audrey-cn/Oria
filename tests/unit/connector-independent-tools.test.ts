// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { it } from 'vitest';
import { hostPythonExecutable, hostRuntimeAvailable } from './helpers/oria-core-host-python';

it.skipIf(!hostRuntimeAvailable)(
  'exercises independent MCP tools offline with isolated service credentials and stdio',
  () => {
    const home = mkdtempSync(join(tmpdir(), 'oria-independent-tools-'));
    try {
      execFileSync(
        hostPythonExecutable!,
        ['-I', '-B', resolve('tests/python/test_connector_independent_tools.py')],
        {
          cwd: home,
          timeout: 45_000,
          stdio: 'pipe',
          env: {
            HOME: home,
            USERPROFILE: home,
            APPDATA: home,
            LOCALAPPDATA: home,
            SystemRoot: process.env.SystemRoot,
            ORIA_CORE_HOME: home,
            PATH: home,
            TMPDIR: home,
            TEMP: home,
            TMP: home,
          },
        }
      );
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
  60_000
);
