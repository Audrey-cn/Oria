import { existsSync } from 'node:fs';
import path from 'node:path';
import { BRAND } from '../shared/brand';

interface DevelopmentAppIdentityPort {
  readonly isPackaged: boolean;
  getPath(name: 'appData'): string;
  setName(name: string): void;
  setPath(name: 'userData', value: string): void;
}

function hasExplicitUserDataDirectory(argv: string[]): boolean {
  return argv.some(
    (argument) => argument === '--user-data-dir' || argument.startsWith('--user-data-dir=')
  );
}

function resolveMigratedUserDataDir(
  appData: string,
  primaryName: string,
  legacyName: string
): string {
  const primary = path.join(appData, primaryName);
  const legacy = path.join(appData, legacyName);
  if (!existsSync(primary) && existsSync(legacy)) {
    return legacy;
  }
  return primary;
}

export function configureDevelopmentAppIdentity(
  app: DevelopmentAppIdentityPort,
  argv: string[]
): void {
  if (app.isPackaged) {
    if (!hasExplicitUserDataDirectory(argv)) {
      app.setPath(
        'userData',
        resolveMigratedUserDataDir(app.getPath('appData'), BRAND.brandName, 'New CC')
      );
    }
    return;
  }

  app.setName(`${BRAND.brandName} Dev`);
  if (hasExplicitUserDataDirectory(argv)) return;
  app.setPath(
    'userData',
    resolveMigratedUserDataDir(app.getPath('appData'), 'oria-dev', 'new-cc-dev')
  );
}
