import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import type {
  OriaCorePythonArtifact,
  OriaCoreRuntimeManifestV2,
  OriaCoreRuntimeTarget,
} from './types';

const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const GIT_OBJECT_ID_PATTERN = /^[a-f0-9]{40}$/;

export class OriaCoreRuntimeValidationError extends Error {
  readonly code = 'ORIA_CORE_RUNTIME_INVALID';

  constructor(
    readonly field: string,
    message: string
  ) {
    super(`${field}: ${message}`);
    this.name = 'OriaCoreRuntimeValidationError';
  }
}

function record(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new OriaCoreRuntimeValidationError(field, 'must be an object');
  }
  return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[], field: string): void {
  const expected = new Set(keys);
  for (const key of Object.keys(value)) {
    if (!expected.has(key)) {
      throw new OriaCoreRuntimeValidationError(
        field === '$' ? 'unknown' : `${field}.${key}`,
        'is not allowed'
      );
    }
  }
  for (const key of keys) {
    if (!(key in value)) throw new OriaCoreRuntimeValidationError(`${field}.${key}`, 'is required');
  }
}

function literal<T extends string | number>(value: unknown, expected: T, field: string): T {
  if (value !== expected) {
    throw new OriaCoreRuntimeValidationError(field, `must equal ${String(expected)}`);
  }
  return expected;
}

function sha256(value: unknown, field: string): string {
  if (typeof value !== 'string' || !SHA256_PATTERN.test(value)) {
    throw new OriaCoreRuntimeValidationError(field, 'must be a lowercase SHA-256 digest');
  }
  return value;
}

function nonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new OriaCoreRuntimeValidationError(field, 'must be a non-empty string');
  }
  return value;
}

function gitObjectId(value: unknown, field: string): string {
  if (typeof value !== 'string' || !GIT_OBJECT_ID_PATTERN.test(value)) {
    throw new OriaCoreRuntimeValidationError(
      field,
      'must be a 40-character lowercase Git object ID'
    );
  }
  return value;
}

function artifact(value: unknown, target: OriaCoreRuntimeTarget): OriaCorePythonArtifact {
  const field = `python.artifacts.${target}`;
  const object = record(value, field);
  const hasIntelPin =
    target === 'darwin-x64' && ('version' in object || 'distributionRelease' in object);
  exactKeys(
    object,
    hasIntelPin ? ['url', 'sha256', 'version', 'distributionRelease'] : ['url', 'sha256'],
    field
  );
  if (typeof object.url !== 'string' || !object.url.startsWith('https://github.com/astral-sh/')) {
    throw new OriaCoreRuntimeValidationError(
      `${field}.url`,
      'must be an official Astral HTTPS URL'
    );
  }
  const source = { url: object.url, sha256: sha256(object.sha256, `${field}.sha256`) };
  if (!hasIntelPin) return source;
  return {
    ...source,
    version: literal(object.version, '3.14.11', `${field}.version`),
    distributionRelease: literal(
      object.distributionRelease,
      '20261208',
      `${field}.distributionRelease`
    ),
  };
}

export function validateOriaCoreRuntimeManifest(value: unknown): OriaCoreRuntimeManifestV2 {
  const root = record(value, '$');
  exactKeys(root, ['schemaVersion', 'oriaCore', 'python', 'buildDependencies', 'entrypoint'], '$');
  literal(root.schemaVersion, 2, 'schemaVersion');

  const oriaCore = record(root.oriaCore, 'oriaCore');
  exactKeys(
    oriaCore,
    [
      'version',
      'commit',
      'sourceRoot',
      'upstreamSourceSha256',
      'runtimeSourceSha256',
      'dependencyLockSha256',
    ],
    'oriaCore'
  );
  const validatedOriaCore: OriaCoreRuntimeManifestV2['oriaCore'] = {
    version: nonEmptyString(oriaCore.version, 'oriaCore.version'),
    commit: gitObjectId(oriaCore.commit, 'oriaCore.commit'),
    sourceRoot: literal(oriaCore.sourceRoot, 'runtime/oria-engine', 'oriaCore.sourceRoot'),
    upstreamSourceSha256: sha256(oriaCore.upstreamSourceSha256, 'oriaCore.upstreamSourceSha256'),
    runtimeSourceSha256: sha256(oriaCore.runtimeSourceSha256, 'oriaCore.runtimeSourceSha256'),
    dependencyLockSha256: sha256(oriaCore.dependencyLockSha256, 'oriaCore.dependencyLockSha256'),
  };

  const python = record(root.python, 'python');
  exactKeys(python, ['version', 'distributionRelease', 'artifacts'], 'python');
  const artifacts = record(python.artifacts, 'python.artifacts');
  const targets = ['darwin-arm64', 'darwin-x64', 'linux-x64', 'win32-arm64', 'win32-x64'] as const;
  exactKeys(artifacts, targets, 'python.artifacts');
  const validatedArtifacts = Object.fromEntries(
    targets.map((target) => [target, artifact(artifacts[target], target)])
  ) as Record<OriaCoreRuntimeTarget, OriaCorePythonArtifact>;

  const entrypoint = record(root.entrypoint, 'entrypoint');
  exactKeys(entrypoint, ['module', 'protocol'], 'entrypoint');

  const buildDependencies = record(root.buildDependencies, 'buildDependencies');
  exactKeys(buildDependencies, ['darwin-x64'], 'buildDependencies');
  const darwinX64 = record(buildDependencies['darwin-x64'], 'buildDependencies.darwin-x64');
  exactKeys(darwinX64, ['openssl'], 'buildDependencies.darwin-x64');
  const openssl = record(darwinX64.openssl, 'buildDependencies.darwin-x64.openssl');
  exactKeys(openssl, ['version', 'url', 'sha256'], 'buildDependencies.darwin-x64.openssl');

  return {
    schemaVersion: 2,
    oriaCore: validatedOriaCore,
    python: {
      version: literal(python.version, '3.14.9', 'python.version'),
      distributionRelease: literal(
        python.distributionRelease,
        '20261021',
        'python.distributionRelease'
      ),
      artifacts: validatedArtifacts,
    },
    buildDependencies: {
      'darwin-x64': {
        openssl: {
          version: literal(
            openssl.version,
            '3.6.3',
            'buildDependencies.darwin-x64.openssl.version'
          ),
          url: literal(
            openssl.url,
            'https://github.com/openssl/openssl/releases/download/openssl-3.6.3/openssl-3.6.3.tar.gz',
            'buildDependencies.darwin-x64.openssl.url'
          ),
          sha256: sha256(openssl.sha256, 'buildDependencies.darwin-x64.openssl.sha256'),
        },
      },
    },
    entrypoint: {
      module: literal(entrypoint.module, 'tui_gateway.entry', 'entrypoint.module'),
      protocol: literal(entrypoint.protocol, 'jsonrpc-2.0-ndjson', 'entrypoint.protocol'),
    },
  };
}

declare const __ORIA_ENGINE_MANIFEST_SHA256__: string;

function mismatchedResource(name: string) {
  return new OriaCoreRuntimeValidationError(
    name,
    'Bundled engine files do not match this Oria build. Reinstall the complete application.'
  );
}

async function readArtifact(directory: string, name: string): Promise<Record<string, unknown>> {
  try {
    return record(JSON.parse(await readFile(path.join(directory, name), 'utf8')), name);
  } catch {
    throw mismatchedResource(name);
  }
}

// Compare the small records sealed by afterPack. Full tree hashing stays in packaging.
async function verifyPackagedArtifacts(
  directory: string,
  target: OriaCoreRuntimeTarget,
  { oriaCore, python }: OriaCoreRuntimeManifestV2
): Promise<void> {
  const [source, runtime] = await Promise.all([
    readArtifact(directory, 'source-artifact.json'),
    readArtifact(directory, 'runtime-artifact.json'),
  ]);
  if (source.schemaVersion !== 2 || source.runtimeSourceSha256 !== oriaCore.runtimeSourceSha256)
    throw mismatchedResource('source-artifact.json');

  const pinned = python.artifacts[target];
  if (
    runtime.schemaVersion !== 2 ||
    runtime.target !== target ||
    runtime.oriaCoreVersion !== oriaCore.version ||
    runtime.oriaCoreCommit !== oriaCore.commit ||
    runtime.upstreamSourceSha256 !== oriaCore.upstreamSourceSha256 ||
    runtime.runtimeSourceSha256 !== oriaCore.runtimeSourceSha256 ||
    runtime.dependencyLockSha256 !== oriaCore.dependencyLockSha256 ||
    runtime.pythonVersion !== (pinned.version ?? python.version) ||
    runtime.distributionRelease !== (pinned.distributionRelease ?? python.distributionRelease) ||
    runtime.sourceArchiveSha256 !== pinned.sha256
  )
    throw mismatchedResource('runtime-artifact.json');
}

export async function readOriaCoreRuntimeManifest(
  manifestPath: string,
  packagedTarget?: OriaCoreRuntimeTarget
): Promise<OriaCoreRuntimeManifestV2> {
  let value: unknown;
  let bytes: Buffer;
  try {
    bytes = await readFile(manifestPath);
    value = JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    if (packagedTarget) throw mismatchedResource('engine-manifest.json');
    throw new OriaCoreRuntimeValidationError(
      '$',
      `cannot read JSON: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  if (
    packagedTarget &&
    (typeof __ORIA_ENGINE_MANIFEST_SHA256__ !== 'string' ||
      createHash('sha256').update(bytes).digest('hex') !== __ORIA_ENGINE_MANIFEST_SHA256__)
  )
    throw mismatchedResource('engine-manifest.json');

  const manifest = validateOriaCoreRuntimeManifest(value);
  if (packagedTarget)
    await verifyPackagedArtifacts(path.dirname(manifestPath), packagedTarget, manifest);
  return manifest;
}
