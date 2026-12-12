import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'vitest';
import {
  createFailureDiagnosticsRecorder,
  type D7FailureDiagnosticsRecorder,
} from './d7-failure-diagnostics';

const roots: string[] = [];
let recorder: D7FailureDiagnosticsRecorder;

beforeEach(() => {
  recorder = createFailureDiagnosticsRecorder({ getRoots: () => roots });
  recorder.registerVitestHooks();
});

afterEach(async () => {
  const pending = roots.splice(0);
  await recorder.cleanupRoots(pending, { recursive: true, force: true });
});

describe('d7 lifecycle fixture', () => {
  it('fails an assertion after hooks are registered', async () => {
    roots.push(await mkdtemp(path.join(os.tmpdir(), 'd7-lifecycle-assert-')));
    throw new Error('ORIGINAL_ASSERTION');
  });

  it('hangs past the short runner timeout', async () => {
    roots.push(await mkdtemp(path.join(os.tmpdir(), 'd7-lifecycle-timeout-')));
    recorder.markPhase('fixture', 'start');
    await new Promise((resolve) => {
      setTimeout(resolve, 1_000);
    });
    recorder.markPhase('fixture', 'complete');
  }, 80);
});
