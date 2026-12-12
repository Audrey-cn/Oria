import { chmodSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';

if (process.platform === 'darwin') {
  const helperPaths = [
    path.join(
      process.cwd(),
      'node_modules',
      'node-pty',
      'prebuilds',
      `${process.platform}-${process.arch}`,
      'spawn-helper'
    ),
    path.join(process.cwd(), 'node_modules', 'node-pty', 'build', 'Release', 'spawn-helper'),
  ];
  const installedHelpers = helperPaths.filter(existsSync);

  if (installedHelpers.length === 0) {
    throw new Error(`node-pty spawn-helper is missing for ${process.platform}-${process.arch}`);
  }

  for (const helperPath of installedHelpers) {
    const mode = statSync(helperPath).mode;
    chmodSync(helperPath, mode | 0o111);
  }
}
