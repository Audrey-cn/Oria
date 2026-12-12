import { describe, it } from 'vitest';
import { createFailureDiagnosticsRecorder } from './d7-failure-diagnostics';

describe('d7 timeout fixture', () => {
  it('hangs past the short runner timeout', async () => {
    const recorder = createFailureDiagnosticsRecorder();
    recorder.registerVitestHooks();
    recorder.markPhase('fixture', 'start');
    await new Promise((resolve) => {
      setTimeout(resolve, 1_000);
    });
    recorder.markPhase('fixture', 'complete');
  }, 80);
});
