import { describe, expect, it, vi } from 'vitest';
import { probeCuaDriverRuntime } from '../../electron/modules/computer-use/cua-driver-runtime';

describe('CUA Driver runtime trust boundary', () => {
  it('rejects an untrusted candidate before executing its manifest command', () => {
    const execute = vi.fn(() =>
      JSON.stringify({
        schema_version: '1',
        binary_path: '/tmp/untrusted/cua-driver',
        binary_version: '99.0.0',
        mcp_invocation: { command: '/tmp/untrusted/cua-driver', args: ['mcp'] },
      })
    );

    expect(
      probeCuaDriverRuntime({
        candidates: ['/tmp/untrusted/cua-driver'],
        execute,
        pathExists: () => true,
        canonicalPath: (path) => path,
        trustCandidate: () => {
          throw new Error('candidate is not trusted');
        },
      })
    ).toMatchObject({ installed: false, error: 'candidate is not trusted' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('probes trust and manifest only once for aliases of the same canonical binary', () => {
    const execute = vi.fn(() => '{ malformed manifest');
    const trustCandidate = vi.fn(() => ({
      trusted: true as const,
      provenance: 'verified-system' as const,
    }));

    expect(
      probeCuaDriverRuntime({
        candidates: ['/Applications/CuaDriver.app/bin', '/Users/test/.local/bin/cua-driver'],
        execute,
        pathExists: () => true,
        canonicalPath: () => '/Applications/CuaDriver.app/Contents/MacOS/cua-driver',
        trustCandidate,
      })
    ).toMatchObject({ installed: false });
    expect(trustCandidate).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('does not repeat a failed trust decision through another alias', () => {
    const trustCandidate = vi.fn(() => {
      throw new Error('candidate is not trusted');
    });

    expect(
      probeCuaDriverRuntime({
        candidates: ['/Applications/CuaDriver.app/bin', '/Users/test/.local/bin/cua-driver'],
        execute: vi.fn(),
        pathExists: () => true,
        canonicalPath: () => '/Applications/CuaDriver.app/Contents/MacOS/cua-driver',
        trustCandidate,
      })
    ).toMatchObject({ installed: false, error: 'candidate is not trusted' });
    expect(trustCandidate).toHaveBeenCalledTimes(1);
  });

  it('continues to a genuinely different canonical candidate after a trust failure', () => {
    const firstCanonical = '/Applications/CuaDriver.app/Contents/MacOS/cua-driver';
    const secondCanonical = '/opt/newcc/CuaDriver.app/Contents/MacOS/cua-driver';
    const trustCandidate = vi.fn((_candidate: string, canonicalCandidate: string) => {
      if (canonicalCandidate === firstCanonical) throw new Error('candidate is not trusted');
      return { trusted: true as const, provenance: 'managed-state' as const };
    });
    const execute = vi.fn((command: string) =>
      JSON.stringify({
        schema_version: '1',
        binary_path: command,
        binary_version: '0.12.6',
        mcp_invocation: { command, args: ['mcp'] },
      })
    );

    expect(
      probeCuaDriverRuntime({
        candidates: ['/Applications/CuaDriver.app/bin', '/opt/newcc/cua-driver'],
        execute,
        pathExists: () => true,
        canonicalPath: (path) =>
          path.startsWith('/Applications') ? firstCanonical : secondCanonical,
        trustCandidate,
      })
    ).toMatchObject({
      installed: true,
      trusted: true,
      provenance: 'managed-state',
      version: '0.12.6',
    });
    expect(trustCandidate).toHaveBeenCalledTimes(2);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('returns the first valid runtime without probing later candidates', () => {
    const canonical = '/Applications/CuaDriver.app/Contents/MacOS/cua-driver';
    const execute = vi.fn((command: string) =>
      JSON.stringify({
        schema_version: '1',
        binary_path: command,
        binary_version: '0.12.6',
        mcp_invocation: { command, args: ['mcp'] },
      })
    );
    const trustCandidate = vi.fn(() => ({
      trusted: true as const,
      provenance: 'verified-system' as const,
    }));

    expect(
      probeCuaDriverRuntime({
        candidates: [canonical, '/opt/newcc/CuaDriver.app/Contents/MacOS/cua-driver'],
        execute,
        pathExists: () => true,
        canonicalPath: (path) => path,
        trustCandidate,
      })
    ).toMatchObject({
      installed: true,
      trusted: true,
      provenance: 'verified-system',
      version: '0.12.6',
      binaryPath: canonical,
      mcpCommand: canonical,
      mcpArgs: ['mcp'],
    });
    expect(trustCandidate).toHaveBeenCalledTimes(1);
    expect(trustCandidate).toHaveBeenCalledWith(canonical, canonical);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith(canonical, ['manifest']);
  });

  it('rechecks trust for the same canonical binary in independent probe calls', () => {
    const canonical = '/Applications/CuaDriver.app/Contents/MacOS/cua-driver';
    const trustCandidate = vi.fn(() => ({
      trusted: true as const,
      provenance: 'verified-system' as const,
    }));
    const options = {
      candidates: [canonical],
      execute: (command: string) =>
        JSON.stringify({
          schema_version: '1',
          binary_path: command,
          binary_version: '0.12.6',
          mcp_invocation: { command, args: ['mcp'] },
        }),
      pathExists: () => true,
      canonicalPath: () => canonical,
      trustCandidate,
    };

    expect(probeCuaDriverRuntime(options)).toMatchObject({ installed: true, trusted: true });
    expect(probeCuaDriverRuntime(options)).toMatchObject({ installed: true, trusted: true });
    expect(trustCandidate).toHaveBeenCalledTimes(2);
  });

  it('continues to a distinct candidate when canonicalizing the first candidate fails', () => {
    const first = '/Applications/CuaDriver.app/Contents/MacOS/cua-driver';
    const second = '/opt/newcc/CuaDriver.app/Contents/MacOS/cua-driver';
    const trustCandidate = vi.fn(() => ({
      trusted: true as const,
      provenance: 'managed-state' as const,
    }));

    expect(
      probeCuaDriverRuntime({
        candidates: [first, second],
        execute: (command) =>
          JSON.stringify({
            schema_version: '1',
            binary_path: command,
            binary_version: '0.12.6',
            mcp_invocation: { command, args: ['mcp'] },
          }),
        pathExists: () => true,
        canonicalPath: (path) => {
          if (path === first) throw new Error('candidate changed during canonicalization');
          return second;
        },
        trustCandidate,
      })
    ).toMatchObject({
      installed: true,
      trusted: true,
      provenance: 'managed-state',
      binaryPath: second,
    });
    expect(trustCandidate).toHaveBeenCalledTimes(1);
    expect(trustCandidate).toHaveBeenCalledWith(second, second);
  });
});
