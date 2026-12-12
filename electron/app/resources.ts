import { app } from 'electron';
import { existsSync } from 'fs';
import { join } from 'path';
import { isDevelopment } from './environment';

/**
 * 资源路径管理
 * 用于定位应用运行时所需的二进制资源
 */

export interface ResourcePaths {
  /** ripgrep 可执行文件路径 */
  rg?: string;
}

export function getResourcePaths(): ResourcePaths {
  const appPath = app.getAppPath();

  const resourcesBase = isDevelopment
    ? join(appPath, '..', 'resources')
    : join(appPath, 'resources');

  const binariesBase = join(resourcesBase, 'binaries');

  const rgPath = join(binariesBase, 'rg.exe');

  return {
    rg: existsSync(rgPath) ? rgPath : undefined,
  };
}
