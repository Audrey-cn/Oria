import path from 'node:path';

export interface DesktopAssetPaths {
  mainPreload: string;
  quickPreload: string;
  mainRenderer: string;
  quickRenderer: string;
}

export function resolveDesktopAssetPaths(appPath: string): DesktopAssetPaths {
  const outputRoot =
    path.basename(appPath) === 'main' && path.basename(path.dirname(appPath)) === 'out'
      ? path.dirname(appPath)
      : path.join(appPath, 'out');
  return {
    mainPreload: path.join(outputRoot, 'preload', 'index.js'),
    quickPreload: path.join(outputRoot, 'preload', 'quick-preload.js'),
    mainRenderer: path.join(outputRoot, 'renderer', 'index.html'),
    quickRenderer: path.join(outputRoot, 'renderer', 'quick.html'),
  };
}
