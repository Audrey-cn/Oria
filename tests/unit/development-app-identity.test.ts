import { describe, expect, it, vi } from 'vitest';

import { configureDevelopmentAppIdentity } from '../../electron/app/development-app-identity';
import { resolveNewCCOriaCoreInstance } from '../../electron/modules/oria-engine/instance';

function appHarness(input: { packaged?: boolean; appData?: string } = {}) {
  return {
    isPackaged: input.packaged ?? false,
    getPath: vi.fn((name: string) => {
      if (name !== 'appData') throw new Error(`Unexpected path request: ${name}`);
      return input.appData ?? '/Users/test/Library/Application Support';
    }),
    setName: vi.fn(),
    setPath: vi.fn(),
  };
}

describe('configureDevelopmentAppIdentity', () => {
  it('isolates an unpackaged Oria launch from the shared Electron identity and data directory', () => {
    const app = appHarness();

    configureDevelopmentAppIdentity(app, ['Electron', 'out/main/index.mjs']);

    expect(app.setName).toHaveBeenCalledWith('Oria Dev');
    expect(app.setPath).toHaveBeenCalledWith(
      'userData',
      '/Users/test/Library/Application Support/oria-dev'
    );
  });

  it('preserves an explicit Electron test user-data directory while still isolating Keychain identity', () => {
    const app = appHarness();

    configureDevelopmentAppIdentity(app, [
      'Electron',
      'out/main/index.mjs',
      '--user-data-dir=/tmp/new-cc-e2e',
    ]);

    expect(app.setName).toHaveBeenCalledWith('Oria Dev');
    expect(app.setPath).not.toHaveBeenCalled();
    expect(app.getPath).not.toHaveBeenCalled();
  });

  it('maps fresh packaged storage to the Oria userData directory while preserving identity', () => {
    const app = appHarness({ packaged: true });

    configureDevelopmentAppIdentity(app, ['Oria']);

    expect(app.setName).not.toHaveBeenCalled();
    expect(app.setPath).toHaveBeenCalledWith(
      'userData',
      '/Users/test/Library/Application Support/Oria'
    );
  });

  it('uses the Oria userData root and defaults new engine state under it', () => {
    const appData = '/Users/test/Library/Application Support';
    const app = appHarness({ packaged: true, appData });

    configureDevelopmentAppIdentity(app, ['Oria']);

    const userDataPath = `${appData}/Oria`;
    expect(app.setPath).toHaveBeenCalledWith('userData', userDataPath);
    const instance = resolveNewCCOriaCoreInstance({
      userDataPath,
      platform: 'darwin',
      homeDirectory: '/Users/test',
    });
    expect(instance.userDataPath).toBe(userDataPath);
    expect(instance.home).toBe(`${userDataPath}/oria-core`);
    expect(instance.gatewayLockDir).toBe(`${userDataPath}/oria-core-control/gateway-locks`);
    expect(instance.backupDir).toBe(`${userDataPath}/oria-core-backups`);
    expect(instance.logDir).toBe(`${userDataPath}/oria-core/logs`);
  });

  it('keeps an explicit test user-data directory untouched in packaged launches', () => {
    const app = appHarness({ packaged: true });

    configureDevelopmentAppIdentity(app, ['New CC', '--user-data-dir=/tmp/new-cc-packaged']);

    expect(app.setPath).not.toHaveBeenCalled();
  });
});
