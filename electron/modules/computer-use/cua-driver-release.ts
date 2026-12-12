import { posix } from 'node:path';

const CUA_REPOSITORY = 'trycua/cua';
const CUA_PRODUCT = 'cua-driver-rs';
const CUA_TAG_PATTERN = /^cua-driver-rs-v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const MAX_RELEASE_ASSET_BYTES = 200 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 1024 * 1024;

export type CuaDriverReleaseChannel = 'stable' | 'prerelease';

interface TrustedCuaDriverRelease {
  tag: string;
  version: string;
  releaseChannel: CuaDriverReleaseChannel;
  manifest: { bytes: number; sha256: string };
  assets: Record<string, { bytes: number; sha256: string }>;
}

/**
 * Oria's independent trust root for remotely downloaded CUA Driver builds.
 * Adding a release requires a reviewed Oria update; a compromised upstream
 * release credential cannot silently introduce an arbitrary newer binary.
 */
export const CUA_DRIVER_TRUSTED_RELEASES: readonly TrustedCuaDriverRelease[] = [
  {
    tag: 'cua-driver-rs-v0.12.6',
    version: '0.12.6',
    releaseChannel: 'prerelease',
    manifest: {
      bytes: 4_695,
      sha256: '08b5c02c9d3932e6d0f844e55fd9467d78ff1b12a700487be40b53a65f6e140e',
    },
    assets: {
      'cua-driver-rs-0.12.6-darwin-universal.tar.gz': {
        bytes: 51_350_611,
        sha256: 'c86d6a9ccb074e6e3bc17292adc31b9c76933c646cb2b52a7d8813429a5a6e6f',
      },
      'cua-driver-rs-0.12.6-linux-arm64-binary.tar.gz': {
        bytes: 23_438_359,
        sha256: '634521f4bffe8f0a256b308868991bf90802033ddb5e2d2846a0574705dafbd6',
      },
      'cua-driver-rs-0.12.6-linux-x86_64-binary.tar.gz': {
        bytes: 23_270_493,
        sha256: '795b8464a25b036fe1a47d9cd1f560d6b4e2ab58e23630c0de3d9feff4757039',
      },
      'cua-driver-rs-0.12.6-windows-arm64.zip': {
        bytes: 21_455_423,
        sha256: 'd066b9fc4aae8aca2ad17ab2b6ec0b2cf0b6fe61f4c15bc981c3dc5176f0f496',
      },
      'cua-driver-rs-0.12.6-windows-x86_64.zip': {
        bytes: 23_014_261,
        sha256: 'fa9a0e54c80bfaec632c66406ee71be09e26fdac91ccd08b6f3e8053036135e9',
      },
    },
  },
  {
    tag: 'cua-driver-rs-v0.14.2',
    version: '0.14.2',
    releaseChannel: 'prerelease',
    manifest: {
      bytes: 5_042,
      sha256: 'c302421ab68a778aad815d9442f2fcb5357b060701cae8fdeaa6ffbe8d2d5ece',
    },
    assets: {
      'cua-driver-rs-0.14.2-darwin-universal.tar.gz': {
        bytes: 59_095_929,
        sha256: 'efc8f88a2f6e7424ab68d080331fd6aa94ef699153f2631d7a9214515151098c',
      },
      'cua-driver-rs-0.14.2-linux-arm64-binary.tar.gz': {
        bytes: 25_895_616,
        sha256: 'bcfd49f9f1b3918a5cb6911136e99d365f621b2501ec5998082786941a6b0460',
      },
      'cua-driver-rs-0.14.2-linux-x86_64-binary.tar.gz': {
        bytes: 25_961_463,
        sha256: '2ee12b6170e22aacde74e672634fcb777d84d4752c2f2de3627365d2fc20a84e',
      },
      'cua-driver-rs-0.14.2-windows-arm64.zip': {
        bytes: 23_621_612,
        sha256: '00b108d1c9d61e4b070f8f0de0163383afb92fa9fd3463cf0bfc3a49a54e0ce0',
      },
      'cua-driver-rs-0.14.2-windows-x86_64.zip': {
        bytes: 25_192_463,
        sha256: '3fe856e5a9b6eac6f06644ba1ef9db9c9279213802f3b5b6975993ce9a12c117',
      },
    },
  },
  {
    tag: 'cua-driver-rs-v0.19.2',
    version: '0.19.2',
    releaseChannel: 'prerelease',
    manifest: {
      bytes: 5_743,
      sha256: '0479bd0b35e1232bed8f7b24d84e3966ca93eb4a73c85f775bddf0f6f8257c09',
    },
    assets: {
      'cua-driver-rs-0.19.2-darwin-universal.tar.gz': {
        bytes: 64_208_192,
        sha256: '33f924cd01ea0e0ce2d3c3b1ac4d983e4e242eec913dd65cd3c1d7ddb142420d',
      },
      'cua-driver-rs-0.19.2-linux-arm64-binary.tar.gz': {
        bytes: 27_366_062,
        sha256: '6b50aa2539cc4870b80ed19861550639613b5763cfc636427fd80dbb84b56096',
      },
      'cua-driver-rs-0.19.2-linux-x86_64-binary.tar.gz': {
        bytes: 27_246_719,
        sha256: '13372e584fcfe4020fe0c5a70ac8d4f0e1c37125f104702d0156d0dddf98fc15',
      },
      'cua-driver-rs-0.19.2-windows-arm64.zip': {
        bytes: 24_986_788,
        sha256: '0474a1ee1ffc9aa58b6a79800f7d1d766ca22f2ee33ab59aa8e843d7047924e1',
      },
      'cua-driver-rs-0.19.2-windows-x86_64.zip': {
        bytes: 26_571_927,
        sha256: '0ed022bac9607db7a42ccea9b3c5cc0cff1849529c620aaa6746a01dc5a4257a',
      },
    },
  },
  {
    tag: 'cua-driver-rs-v0.73.1',
    version: '0.73.1',
    releaseChannel: 'prerelease',
    manifest: {
      bytes: 8_956,
      sha256: '7df976cd34586767f27ce205346e1b4592600e641b907e609730b43e073b716b',
    },
    assets: {
      'cua-driver-rs-0.73.1-darwin-universal.tar.gz': {
        bytes: 71_930_149,
        sha256: '5220ce870ac890240dc6d7649e42cc49b6ad09f07cb745ed52f5c3fd473d24a2',
      },
      'cua-driver-rs-0.73.1-linux-arm64-binary.tar.gz': {
        bytes: 28_807_278,
        sha256: 'e6839364751f5e49dc38fe0e9644175b567d74f1a5de82a75dc7b830b27f09f6',
      },
      'cua-driver-rs-0.73.1-linux-x86_64-binary.tar.gz': {
        bytes: 30_929_918,
        sha256: 'b0be52942719d9a06bf7cd62aded31cef4874a83ef0805685e132bc56e31f925',
      },
      'cua-driver-rs-0.73.1-windows-arm64.zip': {
        bytes: 30_920_000,
        sha256: 'a2863f06b9f726563791cd2f8748c38ae217699cf8ab4d8cdf0f00d790a87cf7',
      },
      'cua-driver-rs-0.73.1-windows-x86_64.zip': {
        bytes: 33_177_350,
        sha256: 'e6108a4ec08ef533cda7e579a68c697a6388e1bcc3b3363115328209f9c3cd82',
      },
    },
  },
] as const;

function trustedRelease(tag: string): TrustedCuaDriverRelease | undefined {
  return CUA_DRIVER_TRUSTED_RELEASES.find((release) => release.tag === tag);
}

export interface CuaDriverReleaseAsset {
  name: string;
  bytes: number;
  sha256: string;
  url: string;
}

export interface CuaDriverRelease {
  tag: string;
  version: string;
  prerelease: boolean;
  releaseChannel: CuaDriverReleaseChannel;
  assets: CuaDriverReleaseAsset[];
  manifestAsset: CuaDriverReleaseAsset;
}

export interface CuaDriverReleasePlan {
  tag: string;
  version: string;
  platform: string;
  arch: string;
  asset: CuaDriverReleaseAsset;
  manifestAsset: CuaDriverReleaseAsset;
}

export interface CuaDriverDownloadedAsset {
  path: string;
  bytes: number;
  sha256: string;
  temporaryRoot?: string;
}

export interface CuaArchiveEntry {
  path: string;
  type?: 'file' | 'directory' | 'symlink' | 'hardlink';
  linkTarget?: string;
}

interface GithubReleaseAssetShape {
  name: string;
  size: number;
  digest: string;
  browser_download_url: string;
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function parseDigest(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.startsWith('sha256:')) {
    throw new Error(`${label} must include a SHA-256 digest.`);
  }
  const digest = value.slice('sha256:'.length).toLowerCase();
  if (!SHA256_PATTERN.test(digest)) {
    throw new Error(`${label} contains an invalid SHA-256 digest.`);
  }
  return digest;
}

function assertAssetSize(value: unknown, label: string, maximum: number): number {
  if (!Number.isSafeInteger(value) || (value as number) <= 0 || (value as number) > maximum) {
    throw new Error(`${label} has an invalid or unsupported size.`);
  }
  return value as number;
}

function expectedGithubAssetUrl(tag: string, name: string): string {
  return `https://github.com/${CUA_REPOSITORY}/releases/download/${tag}/${name}`;
}

function assertOfficialAssetUrl(url: unknown, tag: string, name: string): string {
  if (typeof url !== 'string' || url !== expectedGithubAssetUrl(tag, name)) {
    throw new Error(`CUA Driver asset must use the exact trycua GitHub release URL for ${name}.`);
  }
  return url;
}

function parseReleaseAsset(value: unknown, tag: string): CuaDriverReleaseAsset {
  const asset = record(value, 'GitHub release asset') as unknown as GithubReleaseAssetShape;
  if (typeof asset.name !== 'string' || !asset.name || asset.name.includes('/')) {
    throw new Error('GitHub release asset has an invalid name.');
  }
  const maximum =
    asset.name === 'release-manifest.json' ? MAX_MANIFEST_BYTES : MAX_RELEASE_ASSET_BYTES;
  return {
    name: asset.name,
    bytes: assertAssetSize(asset.size, `CUA Driver asset ${asset.name}`, maximum),
    sha256: parseDigest(asset.digest, `CUA Driver asset ${asset.name}`),
    url: assertOfficialAssetUrl(asset.browser_download_url, tag, asset.name),
  };
}

function semverParts(version: string): [number, number, number] {
  const match = new RegExp(`^${CUA_TAG_PATTERN.source}$`).exec(`cua-driver-rs-v${version}`);
  if (!match) throw new Error(`Invalid CUA Driver semantic version: ${version}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareSemver(left: string, right: string): number {
  const a = semverParts(left);
  const b = semverParts(right);
  for (let index = 0; index < a.length; index += 1) {
    const difference = a[index] - b[index];
    if (difference !== 0) return difference;
  }
  return 0;
}

export function selectLatestCuaDriverRelease(value: unknown): CuaDriverRelease {
  if (!Array.isArray(value)) {
    throw new Error('GitHub releases response must be an array.');
  }

  const candidates: CuaDriverRelease[] = [];
  for (const item of value) {
    const release = record(item, 'GitHub release');
    if (release.draft !== false || typeof release.tag_name !== 'string') continue;
    const match = CUA_TAG_PATTERN.exec(release.tag_name);
    if (!match || !Array.isArray(release.assets)) continue;
    const trusted = trustedRelease(release.tag_name);
    if (!trusted) continue;
    const prerelease = release.prerelease === true;
    if (prerelease !== (trusted.releaseChannel === 'prerelease')) continue;
    const assets = release.assets.map((asset) =>
      parseReleaseAsset(asset, release.tag_name as string)
    );
    const manifestAsset = assets.find((asset) => asset.name === 'release-manifest.json');
    if (!manifestAsset) continue;
    if (
      manifestAsset.bytes !== trusted.manifest.bytes ||
      manifestAsset.sha256 !== trusted.manifest.sha256
    ) {
      continue;
    }
    candidates.push({
      tag: release.tag_name,
      version: `${match[1]}.${match[2]}.${match[3]}`,
      prerelease,
      releaseChannel: trusted.releaseChannel,
      assets,
      manifestAsset,
    });
  }

  candidates.sort((left, right) => compareSemver(right.version, left.version));
  const selected = candidates[0];
  if (!selected) {
    throw new Error('No published CUA Driver release pinned by Oria was found.');
  }
  return selected;
}

function targetAssetName(version: string, platform: string, arch: string): string {
  const normalizedArch = arch.toLowerCase();
  if (platform === 'darwin' && ['arm64', 'aarch64', 'x64', 'x86_64'].includes(normalizedArch)) {
    return `cua-driver-rs-${version}-darwin-universal.tar.gz`;
  }
  if (platform === 'linux') {
    const label = ['arm64', 'aarch64'].includes(normalizedArch)
      ? 'arm64'
      : ['x64', 'x86_64', 'amd64'].includes(normalizedArch)
        ? 'x86_64'
        : null;
    if (label) return `cua-driver-rs-${version}-linux-${label}-binary.tar.gz`;
  }
  if (platform === 'win32') {
    const label = ['arm64', 'aarch64'].includes(normalizedArch)
      ? 'arm64'
      : ['x64', 'x86_64', 'amd64'].includes(normalizedArch)
        ? 'x86_64'
        : null;
    if (label) return `cua-driver-rs-${version}-windows-${label}.zip`;
  }
  throw new Error(`Unsupported CUA Driver platform: ${platform}/${arch}.`);
}

function parseManifestAsset(
  value: unknown
): Pick<CuaDriverReleaseAsset, 'name' | 'bytes' | 'sha256'> {
  const asset = record(value, 'CUA Driver release manifest asset');
  if (typeof asset.name !== 'string' || !asset.name || asset.name.includes('/')) {
    throw new Error('CUA Driver release manifest contains an invalid asset name.');
  }
  if (typeof asset.sha256 !== 'string' || !SHA256_PATTERN.test(asset.sha256.toLowerCase())) {
    throw new Error(`CUA Driver manifest asset ${asset.name} contains an invalid digest.`);
  }
  return {
    name: asset.name,
    bytes: assertAssetSize(
      asset.bytes,
      `CUA Driver manifest asset ${asset.name}`,
      MAX_RELEASE_ASSET_BYTES
    ),
    sha256: asset.sha256.toLowerCase(),
  };
}

export function buildCuaDriverReleasePlan(input: {
  release: CuaDriverRelease;
  manifest: unknown;
  platform: string;
  arch: string;
}): CuaDriverReleasePlan {
  const manifest = record(input.manifest, 'CUA Driver release manifest');
  if (manifest.schemaVersion !== 1) {
    throw new Error('Unsupported CUA Driver release manifest schema.');
  }
  if (manifest.repository !== CUA_REPOSITORY || manifest.product !== CUA_PRODUCT) {
    throw new Error('CUA Driver release manifest has an unexpected repository or product.');
  }
  if (manifest.tag !== input.release.tag || manifest.version !== input.release.version) {
    throw new Error('CUA Driver release manifest tag or version does not match the release.');
  }
  if (!Array.isArray(manifest.assets)) {
    throw new Error('CUA Driver release manifest has no asset catalog.');
  }

  const assetName = targetAssetName(input.release.version, input.platform, input.arch);
  const trusted = trustedRelease(input.release.tag);
  const trustedAsset = trusted?.assets[assetName];
  if (!trusted || trusted.version !== input.release.version || !trustedAsset) {
    throw new Error(`CUA Driver release ${input.release.tag} is not trusted by this Oria build.`);
  }
  const apiAsset = input.release.assets.find((asset) => asset.name === assetName);
  const manifestAsset = manifest.assets
    .map(parseManifestAsset)
    .find((asset) => asset.name === assetName);
  if (!apiAsset || !manifestAsset) {
    throw new Error(`CUA Driver release does not contain the required asset ${assetName}.`);
  }
  if (apiAsset.bytes !== manifestAsset.bytes || apiAsset.sha256 !== manifestAsset.sha256) {
    throw new Error(
      `CUA Driver asset ${assetName} digest or size disagrees with the release manifest.`
    );
  }
  if (apiAsset.bytes !== trustedAsset.bytes || apiAsset.sha256 !== trustedAsset.sha256) {
    throw new Error(`CUA Driver asset ${assetName} does not match Oria's pinned release catalog.`);
  }

  return {
    tag: input.release.tag,
    version: input.release.version,
    platform: input.platform,
    arch: input.arch,
    asset: apiAsset,
    manifestAsset: input.release.manifestAsset,
  };
}

function normalizedArchivePath(value: string): string {
  return value.replaceAll('\\', '/');
}

function isUnsafeArchivePath(value: string): boolean {
  const normalized = normalizedArchivePath(value);
  if (!normalized || normalized.includes('\0') || posix.isAbsolute(normalized)) return true;
  if (/^[a-zA-Z]:/.test(normalized)) return true;
  return normalized.split('/').some((part) => part === '..');
}

export function validateCuaArchiveEntries(entries: CuaArchiveEntry[]): void {
  for (const entry of entries) {
    if (isUnsafeArchivePath(entry.path)) {
      throw new Error(`Unsafe archive path: ${entry.path}`);
    }
    if (entry.type !== 'symlink' && entry.type !== 'hardlink') continue;
    const linkTarget = entry.linkTarget ? normalizedArchivePath(entry.linkTarget) : '';
    if (
      !linkTarget ||
      linkTarget.includes('\0') ||
      posix.isAbsolute(linkTarget) ||
      /^[a-zA-Z]:/.test(linkTarget)
    ) {
      throw new Error(`Unsafe archive link: ${entry.path}`);
    }
    const resolved = posix.normalize(
      posix.join(posix.dirname(normalizedArchivePath(entry.path)), linkTarget)
    );
    if (resolved === '..' || resolved.startsWith('../') || posix.isAbsolute(resolved)) {
      throw new Error(`Unsafe archive link: ${entry.path}`);
    }
  }
}

export function verifyCuaDriverDownload(
  plan: CuaDriverReleasePlan,
  download: CuaDriverDownloadedAsset
): void {
  if (download.bytes !== plan.asset.bytes) {
    throw new Error(
      `CUA Driver download size mismatch: expected ${plan.asset.bytes}, received ${download.bytes}.`
    );
  }
  if (download.sha256.toLowerCase() !== plan.asset.sha256) {
    throw new Error('CUA Driver download checksum verification failed.');
  }
}

export const CUA_DRIVER_RELEASE_LIMITS = {
  maxAssetBytes: MAX_RELEASE_ASSET_BYTES,
  maxManifestBytes: MAX_MANIFEST_BYTES,
} as const;
