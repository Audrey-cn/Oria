import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isAbsolute, join } from 'node:path';
import type { AppUpdater, UpdateInfo } from 'electron-updater';

const semver = createRequire(__filename)('semver') as {
  valid(version: string): string | null;
  gt(candidate: string, current: string): boolean;
  prerelease(version: string): unknown[] | null;
};

const repository = 'Audrey-cn/Oria';
interface Release {
  tag: string;
  version: string;
  assets: Map<string, number>;
}

export async function checkPublicReleases(current: string) {
  if (!semver.valid(current)) throw new Error('Invalid application version');
  // /latest excludes the public beta builds. Never use URLs or release notes from this feed.
  const response = await fetch(`https://api.github.com/repos/${repository}/releases?per_page=100`, {
    credentials: 'omit',
    redirect: 'error',
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Oria-Updater' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error('Release check failed');
  const releases: unknown = await response.json();
  if (!Array.isArray(releases)) throw new Error('Invalid release list');

  let latest: Release | undefined;
  const allowPrerelease = semver.prerelease(current) !== null;
  for (const entry of releases) {
    const tag = entry?.tag_name;
    if (entry?.draft !== false || typeof tag !== 'string' || !/^v?\d[\w.+-]*$/.test(tag)) continue;
    const version = tag.replace(/^v/, '');
    if (!semver.valid(version)) continue;
    if (!allowPrerelease && (entry.prerelease || semver.prerelease(version))) continue;
    if (latest && !semver.gt(version, latest.version)) continue;
    const assets = new Map<string, number>();
    if (Array.isArray(entry.assets)) {
      for (const asset of entry.assets) {
        if (typeof asset?.name === 'string' && Number.isSafeInteger(asset.size) && asset.size > 0) {
          assets.set(asset.name, asset.size);
        }
      }
    }
    latest = { tag, version, assets };
  }
  if (!latest) throw new Error('No compatible release found');
  return { release: latest, available: semver.gt(latest.version, current) };
}

function nativeTarget(): 'nsis' | 'appimage' | undefined {
  if (process.arch !== 'x64' || !process.resourcesPath) return;
  const resources = process.resourcesPath;
  if (!existsSync(join(resources, 'app-update.yml'))) return;
  if (
    process.platform === 'win32' &&
    !process.windowsStore &&
    !process.env.PORTABLE_EXECUTABLE_FILE &&
    existsSync(join(resources, '..', 'Uninstall Oria.exe'))
  )
    return 'nsis';
  // An extracted AppDir or another AppImage's inherited environment must never
  // be mistaken for the running application: the updater replaces APPIMAGE.
  const { APPIMAGE: image, APPDIR: directory } = process.env;
  if (
    process.platform === 'linux' &&
    directory &&
    join(directory, 'resources') === resources &&
    image &&
    isAbsolute(image) &&
    image !== join(directory, 'AppRun') &&
    existsSync(image) &&
    !existsSync(join(resources, 'package-type'))
  )
    return 'appimage';
}

export interface Offer {
  updater: AppUpdater;
  version: string;
  fileName: string;
  sha512: string;
}

function matchesInstaller(info: UpdateInfo, release: Release, windows: boolean): boolean {
  if (
    info.version !== release.version ||
    !Array.isArray(info.files) ||
    info.files.length !== 1 ||
    'packages' in info
  )
    return false;
  const [file] = info.files;
  const names = windows
    ? [`Oria-Setup-${release.version}.exe`]
    : [`Oria-${release.version}.AppImage`, `Oria-${release.version}-x64.AppImage`];
  return (
    names.includes(file?.url) &&
    release.assets.has(file.url) &&
    release.assets.get(file.url) === file.size &&
    info.path === file.url &&
    info.sha512 === file.sha512 &&
    typeof file.sha512 === 'string' &&
    /^[A-Za-z0-9+/]{86}==$/.test(file.sha512)
  );
}

export async function prepareOffer(release: Release): Promise<Offer | undefined> {
  const target = nativeTarget();
  if (!target) return;
  const windows = target === 'nsis';
  const suffix = windows ? '.yml' : '-linux.yml';
  const channel = release.assets.has('latest' + suffix) ? 'latest' : 'beta';
  if (!release.assets.has(channel + suffix)) return;

  // A new provider binds one validated tag to one transfer. The GitHub provider would
  // independently pick a release from Atom, possibly a different version.
  const { NsisUpdater, AppImageUpdater } = await import('electron-updater');
  const updater = windows ? new NsisUpdater() : new AppImageUpdater();
  updater.logger = null;
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.allowDowngrade = false;
  updater.disableWebInstaller = true;
  updater.disableDifferentialDownload = true;
  // electron-updater merges these over its per-installation rollout identifier.
  updater.requestHeaders = { 'x-user-staging-id': '' };
  updater.setFeedURL({
    provider: 'generic',
    url: `https://github.com/${repository}/releases/download/${release.tag}/`,
    channel,
  });
  const result = await updater.checkForUpdates();
  if (result?.isUpdateAvailable !== true || !matchesInstaller(result.updateInfo, release, windows))
    return;
  return {
    updater,
    version: release.version,
    fileName: result.updateInfo.path,
    sha512: result.updateInfo.sha512,
  };
}
