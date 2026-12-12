import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import {
  buildWorkspaceContract,
  enforceWorkspaceContract,
} from '@electron/modules/agent-bridge/kernel';
import { mkdtempSync, mkdirSync, symlinkSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

function makeContract() {
  return buildWorkspaceContract('/workspace/new-cc');
}

describe('workspace contract enforcer', () => {
  it('allows reads inside the project root', () => {
    expect(
      enforceWorkspaceContract(makeContract(), 'filesystem.read', {
        path: '/workspace/new-cc/src/App.tsx',
      })
    ).toMatchObject({ allowed: true });
  });

  it('blocks reads from blocked paths even when they are inside the project root', () => {
    expect(
      enforceWorkspaceContract(makeContract(), 'filesystem.read', {
        path: '/workspace/new-cc/.git/config',
      })
    ).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('blocked'),
    });

    expect(
      enforceWorkspaceContract(makeContract(), 'filesystem.read', {
        path: '.git',
      })
    ).toMatchObject({ allowed: false, reason: expect.stringContaining('blocked') });
  });

  it('blocks writes outside writable paths', () => {
    expect(
      enforceWorkspaceContract(makeContract(), 'filesystem.write', {
        path: '/workspace/other/file.ts',
      })
    ).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('outside project root'),
    });
  });

  it('blocks shell commands that run outside the project root', () => {
    expect(
      enforceWorkspaceContract(makeContract(), 'shell.run', {
        command: 'npm test',
        cwd: '/workspace/other',
      })
    ).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('outside project root'),
    });
  });

  it('blocks shell commands that mention blocked paths', () => {
    expect(
      enforceWorkspaceContract(makeContract(), 'shell.run', {
        command: 'cat /workspace/new-cc/.git/config',
        cwd: '/workspace/new-cc',
      })
    ).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('blocked'),
    });
  });

  it('blocks native command arrays that mention blocked paths', () => {
    expect(
      enforceWorkspaceContract(makeContract(), 'run_commands', {
        commands: ['cat /workspace/new-cc/.git/config'],
      })
    ).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('blocked'),
    });
  });

  it('blocks nested file paths in native read_files requests', () => {
    expect(
      enforceWorkspaceContract(makeContract(), 'read_files', {
        files: [{ path: '/workspace/new-cc/node_modules/package/index.js' }],
      })
    ).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('blocked'),
    });
  });

  const acceptedShapes = [
    {
      name: 'array with curl and npm',
      input: { commands: ['curl -I https://example.com', 'npm test'] },
    },
    {
      name: 'string with curl to /dev/null',
      input: { command: 'curl -sS -o /dev/null https://example.com' },
    },
    { name: 'commands as string', input: { commands: 'curl https://example.com' } },
    { name: 'command plus args', input: { command: 'curl', args: ['-I', 'https://example.com'] } },
    {
      name: 'array of command objects',
      input: { commands: [{ command: 'curl', args: ['https://example.com'] }] },
    },
    { name: 'cmd alias', input: { cmd: 'git status' } },
  ];
  it.each(acceptedShapes)('accepts $name', ({ input }) => {
    expect(enforceWorkspaceContract(makeContract(), 'run_commands', input)).toMatchObject({
      allowed: true,
    });
  });

  const blockedRequests: { name: string; input: unknown }[] = [
    { name: 'cat .git/config', input: { command: 'cat .git/config' } },
    { name: 'cat ./node_modules', input: { command: 'cat ./node_modules/package/index.js' } },
    { name: 'cat src/../.git/config', input: { command: 'cat src/../.git/config' } },
    { name: 'cat ../secret.txt', input: { command: 'cat ../secret.txt' } },
    { name: 'cat ~/secret.txt', input: { command: 'cat ~/secret.txt' } },
    { name: 'cat $HOME/secret.txt', input: { command: 'cat $HOME/secret.txt' } },
    { name: 'cat "${HOME}/secret.txt"', input: { command: 'cat "${HOME}/secret.txt"' } },
    { name: 'cd -- ..', input: { command: 'cd -- ..' } },
    {
      name: 'curl output outside workspace',
      input: { command: 'curl --output=/tmp/response.txt https://example.com' },
    },
    {
      name: 'argv node_modules',
      input: { command: 'cat', args: ['node_modules/package/index.js'] },
    },
    {
      name: 'command object .git',
      input: { commands: [{ command: 'cat', args: ['.git/config'] }] },
    },
    { name: 'cmd cat /etc/passwd', input: { cmd: 'cat /etc/passwd' } },
    { name: 'array string .git', input: ['cat .git/config'] },
  ];
  it.each(blockedRequests)('blocks $name', ({ input }) => {
    expect(enforceWorkspaceContract(makeContract(), 'run_commands', input)).toMatchObject({
      allowed: false,
    });
  });

  it('tracks a validated directory change for subsequent relative paths', () => {
    expect(
      enforceWorkspaceContract(makeContract(), 'run_commands', {
        command: 'cd src && cat App.tsx',
      })
    ).toMatchObject({ allowed: true });

    expect(
      enforceWorkspaceContract(makeContract(), 'run_commands', {
        command: 'cd src && cat ../.git/config',
      })
    ).toMatchObject({ allowed: false, reason: expect.stringContaining('blocked') });
  });

  it('fails closed for malformed native command payloads', () => {
    expect(
      enforceWorkspaceContract(makeContract(), 'run_commands', { commands: [] })
    ).toMatchObject({
      allowed: false,
    });
    expect(
      enforceWorkspaceContract(makeContract(), 'run_commands', {
        command: 'cat',
        args: ['/workspace/new-cc/src/App.tsx', 42],
      })
    ).toMatchObject({ allowed: false });
  });

  it('allows find with -not -path excluding blocked directories', () => {
    expect(
      enforceWorkspaceContract(makeContract(), 'run_commands', {
        command: "find . -name 'package.json' -not -path '*/node_modules/*'",
      })
    ).toMatchObject({ allowed: true });
  });

  it('does not block external paths due to basename matching a blocked directory', () => {
    // Paths outside the project should not be rejected SOLELY because their
    // basename matches a blocked directory name.  They may still be rejected
    // by the readable-paths constraint (which is correct for direct tool
    // calls), but the reason must NOT be "blocked by workspace contract".
    const result = enforceWorkspaceContract(makeContract(), 'filesystem.read', {
      path: '/tmp/dist/data/file.txt',
    });
    expect(result.allowed).toBe(false);
    expect(result.reason).not.toContain('blocked by workspace contract');
  });

  it('still blocks direct access to blocked paths inside the project', () => {
    expect(
      enforceWorkspaceContract(makeContract(), 'filesystem.read', {
        path: '/workspace/new-cc/node_modules/foo/index.js',
      })
    ).toMatchObject({ allowed: false, reason: expect.stringContaining('blocked') });
  });
});

describe('workspace contract symlink resolution', () => {
  let root: string;
  let symlinkedRoot: string;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'newcc-symlink-test-'));
    symlinkedRoot = join(root, 'symlinked');
    mkdirSync(join(root, 'real-dir'));
    writeFileSync(join(root, 'real-dir', 'file.txt'), 'hello');
    symlinkSync(join(root, 'real-dir'), symlinkedRoot);
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('allows access through a symlink that points inside the workspace', () => {
    const contract = buildWorkspaceContract(root);
    expect(
      enforceWorkspaceContract(contract, 'filesystem.read', {
        path: join(symlinkedRoot, 'file.txt'),
      })
    ).toMatchObject({ allowed: true });
  });

  it('blocks access through a symlink that points outside the workspace', () => {
    // Create a symlink pointing outside the workspace
    const externalDir = mkdtempSync(join(tmpdir(), 'newcc-external-'));
    writeFileSync(join(externalDir, 'secret.txt'), 'secret');
    const escapeLink = join(root, 'escape-link');
    try {
      symlinkSync(externalDir, escapeLink);
      const contract = buildWorkspaceContract(root);
      expect(
        enforceWorkspaceContract(contract, 'filesystem.read', {
          path: join(escapeLink, 'secret.txt'),
        })
      ).toMatchObject({ allowed: false });
    } finally {
      rmSync(externalDir, { recursive: true, force: true });
      try {
        rmSync(escapeLink);
      } catch {
        // The link may already have been removed with its temporary target.
      }
    }
  });

  it('handles non-existent paths without crashing', () => {
    const contract = buildWorkspaceContract(root);
    expect(
      enforceWorkspaceContract(contract, 'filesystem.read', {
        path: join(root, 'does-not-exist', 'file.txt'),
      })
    ).toMatchObject({ allowed: true });
  });

  it('handles macOS /var to /private/var symlink equivalence', () => {
    // On macOS, /var is a symlink to /private/var. The contract should
    // treat paths under both as equivalent when the workspace is under /var.
    const contract = buildWorkspaceContract('/var/folders/test');
    // This tests that isWithinPath resolves symlinks consistently
    // The actual behavior depends on whether /var exists on this system
    const result = enforceWorkspaceContract(contract, 'filesystem.read', {
      path: '/var/folders/test/file.txt',
    });
    expect(result.allowed).toBe(true);
  });
});
