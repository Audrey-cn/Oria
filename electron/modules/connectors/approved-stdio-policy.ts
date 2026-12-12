import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  type BigIntStats,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { McpServerConfig } from '../mcp/types';
import type { ApprovedStdioDeclaration, ConnectorOwner } from './types';

const APPROVED_ARGUMENT_TEMPLATES: Readonly<Record<string, readonly (readonly string[])[]>> = {
  'bin/connector': [['--stdio']],
  'bin/server': [['--literal']],
};

function hasExactKeys(value: object, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const sortedExpected = [...expected].sort();
  return (
    actual.length === sortedExpected.length &&
    actual.every((key, index) => key === sortedExpected[index])
  );
}

export type ApprovedStdioPolicyErrorCode =
  'policy_unavailable' | 'component_missing' | 'integrity_mismatch';

export class ApprovedStdioPolicyError extends Error {
  constructor(readonly code: ApprovedStdioPolicyErrorCode) {
    super(
      code === 'component_missing'
        ? 'A required connector component is unavailable.'
        : code === 'policy_unavailable'
          ? 'The connector runtime policy is unavailable.'
          : 'Connector package integrity could not be verified.'
    );
    this.name = 'ApprovedStdioPolicyError';
  }
}

function sameStableMetadata(left: BigIntStats, right: BigIntStats): boolean {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.mode === right.mode &&
    left.size === right.size &&
    left.mtimeNs === right.mtimeNs &&
    left.ctimeNs === right.ctimeNs
  );
}

/** Closed policy for the sole Q6 vertical slice: one package-contained stdio executable. */
export class ApprovedStdioPolicy {
  constructor(private readonly platform: NodeJS.Platform = process.platform) {}

  resolve(owner: ConnectorOwner, declaration: ApprovedStdioDeclaration): McpServerConfig {
    if (
      declaration.kind !== 'mcp' ||
      declaration.transport !== 'stdio' ||
      declaration.runtime.executable !== 'managed-package' ||
      !hasExactKeys(declaration, ['kind', 'key', 'transport', 'runtime', 'requiredComponents']) ||
      !hasExactKeys(declaration.runtime, ['executable', 'relativeExecutable', 'args'])
    ) {
      throw new ApprovedStdioPolicyError('policy_unavailable');
    }
    if (
      owner.inventory.provenance.ownerId !== owner.ownerId ||
      owner.inventory.provenance.pluginId !== owner.pluginId ||
      owner.inventory.provenance.packageDigest !== owner.packageDigest ||
      owner.inventory.provenance.declarationDigest !== owner.declarationDigest
    ) {
      throw new ApprovedStdioPolicyError('integrity_mismatch');
    }
    const declared = owner.inventory.declarations.find(
      (candidate) => candidate.kind === 'mcp' && candidate.key === declaration.key
    );
    if (!declared || JSON.stringify(declared) !== JSON.stringify(declaration)) {
      throw new ApprovedStdioPolicyError('integrity_mismatch');
    }
    if (
      !APPROVED_ARGUMENT_TEMPLATES[declaration.runtime.relativeExecutable]?.some(
        (template) =>
          template.length === declaration.runtime.args.length &&
          template.every((argument, index) => argument === declaration.runtime.args[index])
      )
    ) {
      throw new ApprovedStdioPolicyError('policy_unavailable');
    }

    const inventoryEntry = owner.inventory.packageEntries.find(
      (entry) => entry.path === declaration.runtime.relativeExecutable
    );
    if (!inventoryEntry || (this.platform !== 'win32' && !inventoryEntry.executable)) {
      throw new ApprovedStdioPolicyError('integrity_mismatch');
    }

    let canonicalExecutable: string;
    let descriptor: number | undefined;
    try {
      const rootBefore = lstatSync(owner.packageRoot, { bigint: true });
      if (rootBefore.isSymbolicLink() || !rootBefore.isDirectory()) {
        throw new ApprovedStdioPolicyError('integrity_mismatch');
      }
      const canonicalRoot = realpathSync(owner.packageRoot);
      const executable = resolve(owner.packageRoot, declaration.runtime.relativeExecutable);
      const lexicalRelative = relative(resolve(owner.packageRoot), executable);
      if (!lexicalRelative || lexicalRelative.startsWith('..') || isAbsolute(lexicalRelative)) {
        throw new ApprovedStdioPolicyError('policy_unavailable');
      }
      const before = lstatSync(executable, { bigint: true });
      if (
        before.isSymbolicLink() ||
        !before.isFile() ||
        (this.platform !== 'win32' && (before.mode & 0o111n) === 0n) ||
        before.size !== BigInt(inventoryEntry.byteLength)
      ) {
        throw new ApprovedStdioPolicyError('integrity_mismatch');
      }
      canonicalExecutable = realpathSync(executable);
      if (
        canonicalExecutable !== `${canonicalRoot}${sep}${lexicalRelative}` ||
        !canonicalExecutable.startsWith(`${canonicalRoot}${sep}`)
      ) {
        throw new ApprovedStdioPolicyError('integrity_mismatch');
      }
      descriptor = openSync(executable, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      const opened = fstatSync(descriptor, { bigint: true });
      if (!opened.isFile() || !sameStableMetadata(before, opened)) {
        throw new ApprovedStdioPolicyError('integrity_mismatch');
      }
      const bytes = Buffer.alloc(inventoryEntry.byteLength);
      let offset = 0;
      while (offset < bytes.length) {
        const count = readSync(descriptor, bytes, offset, bytes.length - offset, offset);
        if (count === 0) throw new ApprovedStdioPolicyError('integrity_mismatch');
        offset += count;
      }
      const afterRead = fstatSync(descriptor, { bigint: true });
      const afterPath = lstatSync(executable, { bigint: true });
      const rootAfter = lstatSync(owner.packageRoot, { bigint: true });
      if (
        !sameStableMetadata(opened, afterRead) ||
        afterPath.isSymbolicLink() ||
        !sameStableMetadata(opened, afterPath) ||
        !sameStableMetadata(rootBefore, rootAfter) ||
        realpathSync(executable) !== canonicalExecutable ||
        createHash('sha256').update(bytes).digest('hex') !== inventoryEntry.byteDigest
      ) {
        throw new ApprovedStdioPolicyError('integrity_mismatch');
      }
    } catch (error) {
      if (error instanceof ApprovedStdioPolicyError) throw error;
      throw new ApprovedStdioPolicyError('integrity_mismatch');
    } finally {
      if (descriptor !== undefined) closeSync(descriptor);
    }

    return {
      type: 'stdio',
      command: canonicalExecutable,
      args: [...declaration.runtime.args],
    };
  }

  verifyLaunch(owner: ConnectorOwner, declaration: ApprovedStdioDeclaration): void {
    this.resolve(owner, declaration);
  }
}
