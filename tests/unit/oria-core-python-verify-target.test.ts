import { describe, expect, it } from 'vitest';

describe('defaultOriaCorePythonTarget', () => {
  it('maps platform/arch pairs and rejects unknowns', async () => {
    const mod = await import('../../tools/verify-oria-core-python.mjs');
    expect(mod.defaultOriaCorePythonTarget('linux', 'x64')).toBe('linux-x64');
    expect(mod.defaultOriaCorePythonTarget('darwin', 'arm64')).toBe('darwin-arm64');
    expect(mod.defaultOriaCorePythonTarget('darwin', 'x64')).toBe('darwin-x64');
    expect(mod.defaultOriaCorePythonTarget('win32', 'arm64')).toBe('win32-arm64');
    expect(mod.defaultOriaCorePythonTarget('win32', 'x64')).toBe('win32-x64');
    expect(() => mod.defaultOriaCorePythonTarget('linux', 'arm64')).toThrow(/Unsupported platform/);
    expect(() => mod.defaultOriaCorePythonTarget('win32', 'ia32')).toThrow(/Unsupported platform/);
  });
});
