import { describe, expect, it } from 'vitest';
import { runPythonVerification } from '../../tools/oria-core-verification-isolation.mjs';

describe('Oria Core interpreter verification', () => {
  const options = { label: 'Bundled interpreter probe', env: process.env };

  it('identifies and terminates a stalled interpreter during an import', () => {
    expect(() =>
      runPythonVerification(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
        ...options,
        timeout: 150,
      })
    ).toThrow('Bundled interpreter probe failed (timed out after 150 ms)');
  });

  it('retains the original error for failed imports and the output for successful ones', () => {
    expect(() =>
      runPythonVerification(
        process.execPath,
        ['-e', 'console.error("import failed"); process.exit(2)'],
        options
      )
    ).toThrow(/exit 2[\s\S]*import failed/);
    const result = runPythonVerification(process.execPath, ['-e', 'console.log("ready")'], options);
    expect(result.stdout.trim()).toBe('ready');
  });
});
