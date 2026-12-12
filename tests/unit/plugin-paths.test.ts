import { describe, expect, it } from 'vitest';
import { sourceToLocalPath } from '@electron/modules/plugins/plugin-paths';

describe('plugin path normalization', () => {
  it('converts an encoded Windows file URL to a drive-qualified local path', () => {
    expect(sourceToLocalPath('file:///C:/Users/example/My%20Plugins/plugin.git', 'win32')).toBe(
      'C:\\Users\\example\\My Plugins\\plugin.git'
    );
  });
});
