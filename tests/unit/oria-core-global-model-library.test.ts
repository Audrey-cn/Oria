import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const python = process.env.NEW_CC_ORIA_CORE_TEST_PYTHON;

describe.skipIf(!python)('Hermes global model library runtime', () => {
  it.each(['normal', 'worker', 'bypass'])(
    'resolves the %s model policy without changing Profile config or tool credentials',
    (scenario) => {
      const output = execFileSync(
        python!,
        [
          '-I',
          '-B',
          'tests/fixtures/oria-core/global-model-library.py',
          path.resolve('runtime/oria-engine'),
          scenario,
        ],
        {
          encoding: 'utf8',
          timeout: 30_000,
          // Only pass interpreter/OS essentials. The fixture sets up its own
          // temporary home and profile before importing the runtime.
          env: {
            PATH: process.env.PATH,
            SystemRoot: process.env.SystemRoot,
            TMPDIR: process.env.TMPDIR,
            TMP: process.env.TMP,
            TEMP: process.env.TEMP,
          },
        }
      );
      expect(output).toContain(
        scenario === 'bypass'
          ? 'PASS: bypass worker never enters global model library'
          : 'PASS: main and auxiliary use global credentials'
      );
    },
    40_000
  );
});
