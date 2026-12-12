import { execFile } from 'child_process';
import type {
  AuthorizedExecutionClaims,
  AuthorizedExecutionVerifier,
  VerifiedExecutionReceipt,
} from '../modules/execution-policy';
import {
  commandExecutionFingerprint,
  expectedAuthorizedExecutionClaims,
} from '../modules/execution-policy';

export interface SafeCommandValidationResult {
  valid: boolean;
  reason?: string;
  sanitized?: string;
}

export interface SafeCommandOptions {
  timeoutMs?: number;
  maxBuffer?: number;
  cwd?: string;
  windowsHide?: boolean;
  receipt?: VerifiedExecutionReceipt;
  authorizationClaims?: AuthorizedExecutionClaims;
  authorizationVerifier?: AuthorizedExecutionVerifier;
}

const MAX_COMMAND_LENGTH = 10_000;

/** Structural validation only. Permission policy owns command risk and consent. */
export function validateSafeCommand(command: string): SafeCommandValidationResult {
  if (!command || typeof command !== 'string') {
    return { valid: false, reason: 'Command must be a non-empty string.' };
  }
  if (command.length > MAX_COMMAND_LENGTH) {
    return {
      valid: false,
      reason: `Command exceeds maximum length of ${MAX_COMMAND_LENGTH} characters.`,
    };
  }
  const trimmed = command.trim();
  if (!trimmed) {
    return { valid: false, reason: 'Command cannot be empty or whitespace-only.' };
  }
  return { valid: true, sanitized: trimmed };
}

export type CommandParseResult =
  { ok: true; command: string; args: string[]; reason?: undefined } | { ok: false; reason: string };

/** Parse a direct execFile invocation. This is syntax handling, not permission policy. */
export function parseCommandLine(input: string): CommandParseResult {
  const args: string[] = [];
  let current = '';
  let inQuotes = false;
  let quoteChar = '';
  const trimmed = input.trim();

  for (let index = 0; index < trimmed.length; index += 1) {
    const character = trimmed[index];
    if (inQuotes) {
      if (character === quoteChar) inQuotes = false;
      else current += character;
    } else if (character === '"' || character === "'") {
      inQuotes = true;
      quoteChar = character;
    } else if (character === ' ' || character === '\t') {
      if (current) {
        args.push(current);
        current = '';
      }
    } else {
      current += character;
    }
  }

  if (inQuotes) return { ok: false, reason: `Unclosed quote: ${quoteChar}` };
  if (current) args.push(current);
  const executable = args[0] || '';
  if (!executable) return { ok: false, reason: 'Command cannot be empty or whitespace-only.' };
  return { ok: true, command: executable, args: args.slice(1) };
}

export interface SafeCommandResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  error?: string;
}

/**
 * Legacy direct-exec adapter. It is fail-closed unless the unified policy's paired verifier
 * accepts the process-local token; callers needing shell composition use CommandExecutorService.
 */
export function runSafeCommand(
  command: string,
  options: SafeCommandOptions = {}
): Promise<SafeCommandResult> {
  const validation = validateSafeCommand(command);
  if (!validation.valid) {
    const error = validation.reason || 'Command validation failed.';
    return Promise.resolve({ stdout: '', stderr: error, exitCode: null, error });
  }
  const parsed = parseCommandLine(validation.sanitized!);
  if (!parsed.ok) {
    return Promise.resolve({
      stdout: '',
      stderr: parsed.reason,
      exitCode: null,
      error: parsed.reason,
    });
  }
  const safeOptions = {
    timeout: options.timeoutMs ?? 30_000,
    maxBuffer: options.maxBuffer ?? 1024 * 1024,
    cwd: options.cwd ?? process.cwd(),
    windowsHide: options.windowsHide ?? true,
  };
  const expectedFingerprint = commandExecutionFingerprint(
    'safe-command',
    validation.sanitized!,
    safeOptions.cwd,
    undefined,
    safeOptions.cwd
  );
  const expectedClaims = expectedAuthorizedExecutionClaims(
    options.authorizationClaims,
    expectedFingerprint
  );
  if (
    !expectedClaims ||
    !options.authorizationVerifier?.consumeReceipt(options.receipt, expectedClaims)
  ) {
    return Promise.resolve({
      stdout: '',
      stderr: 'Authorized execution is required.',
      exitCode: null,
      error: 'Authorized execution is required.',
    });
  }
  return new Promise((resolve) => {
    execFile(parsed.command, parsed.args, safeOptions, (error, stdout, stderr) => {
      if (error) {
        resolve({
          stdout: stdout || '',
          stderr: stderr || '',
          exitCode: typeof error.code === 'number' ? error.code : null,
          error: error.message,
        });
      } else {
        resolve({ stdout: stdout || '', stderr: stderr || '', exitCode: 0 });
      }
    });
  });
}
