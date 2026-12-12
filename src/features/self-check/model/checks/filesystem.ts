import type { SelfCheckItem } from '../types';
import { passItem, warnItem, skipItem, getElectronApi, elapsed } from '../check-utils';

export async function checkFilesystem(): Promise<SelfCheckItem> {
  const start = performance.now();
  const fs = getElectronApi()?.filesystem as Record<string, unknown> | undefined;
  if (!fs) {
    return skipItem(
      'filesystem-api',
      'filesystem',
      'Filesystem',
      'Checks filesystem bridge availability',
      'Filesystem API is unavailable.'
    );
  }

  const methods = [
    'readFile',
    'writeFile',
    'readDirectory',
    'exists',
    'deleteFile',
    'ensureDir',
    'stat',
    'copyFile',
    'moveFile',
    'resolvePath',
  ].filter((method) => typeof fs[method] === 'function');
  if (methods.length > 0) {
    return passItem(
      'filesystem-api',
      'filesystem',
      'Filesystem',
      'Checks filesystem bridge availability',
      `Available methods: ${methods.join(', ')}`,
      elapsed(start)
    );
  }
  return warnItem(
    'filesystem-api',
    'filesystem',
    'Filesystem',
    'Checks filesystem bridge availability',
    'Filesystem object exists but has no expected methods.',
    'Check preload filesystem exports.',
    elapsed(start)
  );
}
