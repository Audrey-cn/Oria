import { spawn, type ChildProcess } from 'child_process';
import { isAbsolute, resolve } from 'path';
import type {
  AuthorizedExecutionClaims,
  AuthorizedExecutionVerifier,
  VerifiedExecutionReceipt,
} from '../execution-policy';
import {
  expectedAuthorizedExecutionClaims,
  permissionRequestFingerprint,
} from '../execution-policy';
import type { SandboxConfig, SandboxResult } from './types';
import { DEFAULT_SANDBOX_CONFIG } from './types';

class SandboxService {
  private config: SandboxConfig = DEFAULT_SANDBOX_CONFIG;
  private authorizationVerifier?: AuthorizedExecutionVerifier;

  configure(config: Partial<SandboxConfig>): SandboxConfig {
    this.config = { ...this.config, ...config };
    return { ...this.config };
  }

  getConfig(): SandboxConfig {
    return { ...this.config };
  }

  setAuthorizationVerifier(verifier: AuthorizedExecutionVerifier): void {
    this.authorizationVerifier = verifier;
  }

  /** Structural facts only. Command risk is decided by NewCcPermissionEngine. */
  validateCommand(command: string): SandboxResult {
    const allowed = typeof command === 'string' && command.trim().length > 0;
    return {
      allowed,
      ...(!allowed ? { reason: 'Command must be a non-empty string.' } : {}),
      sandboxed: this.config.level !== 'off',
      level: this.config.level,
    };
  }

  /** Canonicalization only. Workspace scope is a permission-engine fact. */
  validateFilePath(filePath: string, workingDir: string): SandboxResult {
    const valid = typeof filePath === 'string' && filePath.trim().length > 0;
    if (valid) {
      if (isAbsolute(filePath)) resolve(filePath);
      else resolve(workingDir, filePath);
    }
    return {
      allowed: valid,
      ...(!valid ? { reason: 'File path must be a non-empty string.' } : {}),
      sandboxed: this.config.level !== 'off',
      level: this.config.level,
    };
  }

  spawnIsolated(
    command: string,
    args: string[],
    options: {
      cwd?: string;
      timeoutMs?: number;
      env?: Record<string, string>;
      receipt?: VerifiedExecutionReceipt;
      authorizationClaims?: AuthorizedExecutionClaims;
      workspaceRoot?: string;
    } = {}
  ): { process: ChildProcess; kill: () => void } {
    const timeoutMs = options.timeoutMs ?? 30_000;
    const cwd = options.cwd ? resolve(options.cwd) : process.cwd();
    const expectedFingerprint = permissionRequestFingerprint(
      'sandbox.spawn',
      { command, args, cwd, ...(options.env ? { env: options.env } : {}) },
      options.workspaceRoot ?? cwd
    );
    const expectedClaims = expectedAuthorizedExecutionClaims(
      options.authorizationClaims,
      expectedFingerprint
    );
    if (
      !expectedClaims ||
      !this.authorizationVerifier?.consumeReceipt(options.receipt, expectedClaims)
    ) {
      throw new Error('Authorized execution is required.');
    }
    const child = spawn(command, args, {
      cwd,
      env: { ...process.env, ...(options.env ?? {}) },
      windowsHide: true,
      shell: false,
    });
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      setTimeout(() => {
        if (!child.killed) child.kill('SIGKILL');
      }, 1_000);
    }, timeoutMs);
    const cleanup = () => clearTimeout(timer);
    child.on('exit', cleanup);
    child.on('error', cleanup);
    return {
      process: child,
      kill: () => {
        clearTimeout(timer);
        if (!child.killed) child.kill();
      },
    };
  }
}

export const sandboxService = new SandboxService();
