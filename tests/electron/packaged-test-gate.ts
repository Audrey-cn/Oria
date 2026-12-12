import { existsSync } from 'node:fs';
import { join } from 'node:path';

type PackagedPlatform = NodeJS.Platform;

type ResolvePackagedExecutableOptions = {
  cwd?: string;
  platform?: PackagedPlatform;
  target?: string;
};

type PackagedSkipReasonInput = {
  executablePath: string;
  skipValue?: string;
  executableExists?: (path: string) => boolean;
};

export function resolvePackagedExecutable(options: ResolvePackagedExecutableOptions = {}): string {
  const cwd = options.cwd ?? process.cwd();
  const platform = options.platform ?? process.platform;

  if (platform === 'darwin') {
    const target =
      options.target ??
      process.env.NEW_CC_E2E_PACKAGED_TARGET ??
      (process.arch === 'arm64' ? 'darwin-arm64' : 'darwin-x64');
    const directory = target === 'darwin-arm64' ? 'mac-arm64' : 'mac';
    return join(cwd, 'release', directory, 'Oria.app', 'Contents', 'MacOS', 'Oria');
  }
  if (platform === 'win32') {
    const target =
      options.target ??
      process.env.NEW_CC_E2E_PACKAGED_TARGET ??
      (process.arch === 'arm64' ? 'win32-arm64' : 'win32-x64');
    return join(
      cwd,
      'release',
      target === 'win32-arm64' ? 'win-arm64-unpacked' : 'win-unpacked',
      'Oria.exe'
    );
  }
  return join(cwd, 'release', 'linux-unpacked', 'oria');
}

export function packagedSkipReason({
  executablePath,
  skipValue = process.env.NEW_CC_SKIP_PACKAGED_E2E,
  executableExists = existsSync,
}: PackagedSkipReasonInput): string | undefined {
  if (skipValue !== '0') {
    return 'Set NEW_CC_SKIP_PACKAGED_E2E=0 to run packaged Electron E2E.';
  }
  if (!executableExists(executablePath)) {
    return `Packaged Electron executable does not exist: ${executablePath}`;
  }
  return undefined;
}
