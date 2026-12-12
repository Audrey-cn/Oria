import { describe, expect, it } from 'vitest';

describe('packaging uv compatibility', () => {
  it('rejects old parsers before lock resolution and accepts supported releases', async () => {
    const { assertPackagingUvVersion } = await import('../../tools/prepare-oria-core-python.mjs');
    expect(() => assertPackagingUvVersion('uv 0.8.22')).toThrow(/0.13.6/);
    expect(() => assertPackagingUvVersion('uv 0.9.20')).toThrow(/0.13.6/);
    expect(() => assertPackagingUvVersion('unexpected')).toThrow(/version/);
    expect(() => assertPackagingUvVersion('uv 0.13.6 (x86_64-unknown-linux-gnu)')).not.toThrow();
    expect(() => assertPackagingUvVersion('uv 0.14.0')).not.toThrow();
  });
});
