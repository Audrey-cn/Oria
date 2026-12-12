import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveDesktopAssetPaths } from '../../electron/app/runtime-assets';

describe('chunk-independent Electron runtime asset paths', () => {
  it('resolves sibling preload and renderer assets from the development main output', () => {
    expect(resolveDesktopAssetPaths('/Users/test/New-cc/out/main')).toEqual({
      mainPreload: path.join('/Users/test/New-cc/out/preload/index.js'),
      quickPreload: path.join('/Users/test/New-cc/out/preload/quick-preload.js'),
      mainRenderer: path.join('/Users/test/New-cc/out/renderer/index.html'),
      quickRenderer: path.join('/Users/test/New-cc/out/renderer/quick.html'),
    });
  });

  it('resolves preload and renderer assets from the application root', () => {
    expect(
      resolveDesktopAssetPaths('/Applications/New CC.app/Contents/Resources/app.asar')
    ).toEqual({
      mainPreload: path.join(
        '/Applications/New CC.app/Contents/Resources/app.asar',
        'out/preload/index.js'
      ),
      quickPreload: path.join(
        '/Applications/New CC.app/Contents/Resources/app.asar',
        'out/preload/quick-preload.js'
      ),
      mainRenderer: path.join(
        '/Applications/New CC.app/Contents/Resources/app.asar',
        'out/renderer/index.html'
      ),
      quickRenderer: path.join(
        '/Applications/New CC.app/Contents/Resources/app.asar',
        'out/renderer/quick.html'
      ),
    });
  });
});
