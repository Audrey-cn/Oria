/**
 * Plugin tool execution — resolve scripts, validate commands, and run plugin
 * tools through the safe-command pipeline or node script invocations.
 *
 * Extracted from ToolRegistryService so plugin execution security logic can be
 * audited, tested, and evolved independently of the core approval workflow.
 */

import { execFile } from 'child_process';
import { existsSync, readdirSync } from 'fs';
import path from 'path';
import type { AgentToolContext } from '@oria/agent-core';
import type { SafeCommandOptions, SafeCommandResult } from '../../shared/safe-command';
import type { CommandExecutorService } from '../command-executor';
import {
  authorizedExecutionClaimsFromContext,
  commandExecutionFingerprint,
  expectedAuthorizedExecutionClaims,
  permissionRequestFingerprint,
  verifiedExecutionReceiptFromContext,
  type AuthorizedExecutionVerifier,
} from '../execution-policy';
import type { PluginExecutionAuditRecord } from './types';

interface PluginToolDeps {
  authorizationVerifier: AuthorizedExecutionVerifier;
  commandExecutor: CommandExecutorService;
  pluginCapabilities: Map<string, import('./types').ToolCapability>;
  pluginPaths: Map<string, string>;
  recordPluginExecution?: (record: Omit<PluginExecutionAuditRecord, 'id' | 'timestamp'>) => void;
}

/**
 * Execute a plugin tool by looking up its capability, resolving a script or
 * safe command, and running it through the approval pipeline.
 */
export async function executePluginTool(
  deps: PluginToolDeps,
  pluginId: string,
  toolName: string,
  input: Record<string, unknown>,
  context?: AgentToolContext
): Promise<string> {
  const sessionId = resolveSessionId(deps, input) || 'plugin-session';
  const command = typeof input.command === 'string' ? input.command : '';
  recordAudit(deps, {
    pluginId,
    toolName,
    sessionId,
    status: 'attempt',
    command: command || undefined,
  });
  const receipt = context ? verifiedExecutionReceiptFromContext(context) : undefined;
  if (!receipt || !context) {
    return `Plugin tool ${toolName} was not executed: authorized execution is required.`;
  }

  const capability = Array.from(deps.pluginCapabilities.values()).find(
    (c) => c.pluginId === pluginId && c.name === toolName && c.kind === 'tool'
  );
  if (!capability) {
    recordAudit(deps, {
      pluginId,
      toolName,
      sessionId,
      status: 'error',
      command: command || undefined,
      error: `Plugin tool not found: ${pluginId}/${toolName}`,
    });
    return `Plugin tool not found: ${pluginId}/${toolName}`;
  }

  const pluginPath = deps.pluginPaths.get(pluginId);

  if (pluginPath && existsSync(pluginPath)) {
    return executePluginScript(deps, pluginId, toolName, command, pluginPath, input, context!);
  }

  if (!command.trim()) {
    recordAudit(deps, {
      pluginId,
      toolName,
      sessionId,
      status: 'error',
      error: `Plugin tool ${toolName} requires a non-empty command input.`,
    });
    return `Plugin tool ${toolName} requires a non-empty command input.`;
  }

  return executeSafeCommand(deps, pluginId, toolName, command, input, context!);
}

/**
 * Try to find and run a plugin script from the plugin's `scripts/` directory.
 * Falls back to `executeSafeCommand` if no script is found.
 */
async function executePluginScript(
  deps: PluginToolDeps,
  pluginId: string,
  toolName: string,
  command: string,
  pluginPath: string,
  input: Record<string, unknown>,
  context: AgentToolContext
): Promise<string> {
  const scriptsDir = path.join(pluginPath, 'scripts');
  if (!existsSync(scriptsDir)) {
    return executeSafeCommand(deps, pluginId, toolName, command, input, context);
  }

  try {
    const resolvedSessionId = resolveSessionId(deps, input);
    recordAudit(deps, {
      pluginId,
      toolName,
      sessionId: resolvedSessionId || 'plugin-session',
      status: 'approved',
      runner: 'script',
      command: command || undefined,
      message: `Plugin tool ${toolName} received unified authorization for script execution.`,
    });

    const scriptPath = resolvePluginScript(scriptsDir, command);
    if (scriptPath) {
      const receipt = verifiedExecutionReceiptFromContext(context);
      const workspaceRoot = context.cwd ?? process.cwd();
      const authorizedToolName = `plugin_${pluginId}_${toolName}`;
      const expectedClaims = expectedAuthorizedExecutionClaims(
        authorizedExecutionClaimsFromContext(context),
        permissionRequestFingerprint(authorizedToolName, input, workspaceRoot)
      );
      if (!expectedClaims || !deps.authorizationVerifier.consumeReceipt(receipt, expectedClaims)) {
        return `Plugin tool ${toolName} was not executed: authorized execution is required.`;
      }
      const scriptResult = await runPluginScript(scriptPath, input, {
        timeoutMs: 30_000,
        maxBuffer: 1024 * 1024,
        cwd: pluginPath,
        windowsHide: true,
      });
      return finalizePluginResult(deps, {
        pluginId,
        toolName,
        sessionId: resolvedSessionId || 'plugin-session',
        runner: 'script',
        command: command || undefined,
        scriptPath,
        result: scriptResult,
      });
    }

    if (!command.trim()) {
      const message = `Plugin tool ${toolName} was not executed: no matching script found in scripts/ and no command input was provided.`;
      recordAudit(deps, {
        pluginId,
        toolName,
        sessionId: resolvedSessionId || 'plugin-session',
        status: 'error',
        runner: 'script',
        error: message,
      });
      return message;
    }

    return executeSafeCommand(deps, pluginId, toolName, command, input, context);
  } catch (error) {
    const message = `Plugin tool error: ${error instanceof Error ? error.message : 'Unknown error'}`;
    recordAudit(deps, {
      pluginId,
      toolName,
      sessionId: resolveSessionId(deps, input) || 'plugin-session',
      status: 'error',
      runner: 'script',
      command: command || undefined,
      error: message,
    });
    return message;
  }
}

/**
 * Resolve a script file from the plugin's `scripts/` directory.
 *
 * Tries, in order:
 *  1. A filename matching the command text.
 *  2. The sole script file if there is exactly one.
 *  3. Known aliases (compile → compile_latex.py, etc.).
 */
export function resolvePluginScript(scriptsDir: string, command: string): string | null {
  const knownScripts = readdirSync(scriptsDir);
  const scriptFiles = knownScripts.filter(
    (f) => f.endsWith('.js') || f.endsWith('.mjs') || f.endsWith('.py') || f.endsWith('.ps1')
  );

  const preferredFile = command
    ? knownScripts.find((f) => f.toLowerCase().includes(command.toLowerCase()))
    : undefined;
  if (preferredFile) return path.join(scriptsDir, preferredFile);

  if (scriptFiles.length === 1) return path.join(scriptsDir, scriptFiles[0]);

  const scriptMap: Record<string, string> = {
    compile: 'compile_latex.py',
    doctor: 'latex_doctor.py',
    install: 'texlive_runtime_installer.py',
  };
  for (const [key, filename] of Object.entries(scriptMap)) {
    if (command.toLowerCase().includes(key)) {
      const fullPath = path.join(scriptsDir, filename);
      if (existsSync(fullPath)) return fullPath;
    }
  }

  return null;
}

export function buildPluginScriptCommand(
  scriptPath: string,
  input: Record<string, unknown>
): { command: string; args: string[] } {
  const payload = JSON.stringify(input);
  const extension = path.extname(scriptPath).toLowerCase();

  if (extension === '.py') {
    return {
      command: process.platform === 'win32' ? 'python' : 'python3',
      args: [scriptPath, payload],
    };
  }

  if (extension === '.ps1') {
    return {
      command: process.platform === 'win32' ? 'powershell.exe' : 'pwsh',
      args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, payload],
    };
  }

  return {
    command: 'node',
    args: [scriptPath, payload],
  };
}

function runPluginScript(
  scriptPath: string,
  input: Record<string, unknown>,
  options: SafeCommandOptions
): Promise<SafeCommandResult> {
  const { command, args } = buildPluginScriptCommand(scriptPath, input);
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      {
        timeout: options.timeoutMs ?? 30_000,
        maxBuffer: options.maxBuffer ?? 1024 * 1024,
        cwd: options.cwd ?? process.cwd(),
        windowsHide: options.windowsHide ?? true,
      },
      (error, stdout, stderr) => {
        if (error) {
          const code = typeof error.code === 'number' ? error.code : null;
          resolve({
            stdout: stdout || '',
            stderr: stderr || '',
            exitCode: code,
            error: error.message,
          });
          return;
        }

        resolve({
          stdout: stdout || '',
          stderr: stderr || '',
          exitCode: 0,
        });
      }
    );
  });
}

/** Execute a shell command using the authorization already issued by the unified policy. */
async function executeSafeCommand(
  deps: PluginToolDeps,
  pluginId: string,
  toolName: string,
  command: string,
  input: Record<string, unknown>,
  context: AgentToolContext
): Promise<string> {
  const resolvedSessionId = resolveSessionId(deps, input);
  recordAudit(deps, {
    pluginId,
    toolName,
    sessionId: resolvedSessionId || 'plugin-session',
    status: 'approved',
    runner: 'command',
    command,
    message: `Plugin tool ${toolName} received unified authorization for command execution.`,
  });
  const workspaceRoot = context.cwd ?? process.cwd();
  const authorizedToolName = `plugin_${pluginId}_${toolName}`;
  const parentFingerprint = permissionRequestFingerprint(authorizedToolName, input, workspaceRoot);
  const parentClaims = expectedAuthorizedExecutionClaims(
    authorizedExecutionClaimsFromContext(context),
    parentFingerprint
  );
  if (!parentClaims) {
    return `Plugin tool ${toolName} was not executed: authorized execution is required.`;
  }
  const childFingerprint = commandExecutionFingerprint(
    authorizedToolName,
    command,
    workspaceRoot,
    undefined,
    workspaceRoot
  );
  const childReceipts = deps.authorizationVerifier.deriveReceipts(
    verifiedExecutionReceiptFromContext(context),
    parentClaims,
    [childFingerprint]
  );
  if (!childReceipts?.[0]) {
    return `Plugin tool ${toolName} was not executed: authorized execution is required.`;
  }
  const execution = await deps.commandExecutor.executeCommand(
    command,
    workspaceRoot,
    undefined,
    undefined,
    childReceipts[0],
    { ...parentClaims, requestFingerprint: childFingerprint },
    { toolName: authorizedToolName, workspaceRoot }
  );
  const result: SafeCommandResult = {
    stdout: execution.stdout,
    stderr: execution.stderr,
    exitCode: execution.exitCode,
    ...(execution.status === 'failed'
      ? { error: execution.stderr || 'Plugin command execution failed.' }
      : {}),
  };
  if (result.error || result.exitCode !== 0) {
    return finalizePluginResult(deps, {
      pluginId,
      toolName,
      sessionId: resolvedSessionId || 'plugin-session',
      runner: 'command',
      command,
      result,
    });
  }

  return finalizePluginResult(deps, {
    pluginId,
    toolName,
    sessionId: resolvedSessionId || 'plugin-session',
    runner: 'command',
    command,
    result,
  });
}

function resolveSessionId(_deps: PluginToolDeps, input: Record<string, unknown>): string | null {
  return typeof input.sessionId === 'string' && input.sessionId.trim()
    ? input.sessionId.trim()
    : null;
}

function recordAudit(
  deps: PluginToolDeps,
  record: Omit<PluginExecutionAuditRecord, 'id' | 'timestamp'>
): void {
  deps.recordPluginExecution?.(record);
}

function formatPluginResult(result: SafeCommandResult): string {
  return [result.stdout, result.stderr].filter(Boolean).join('\n').trim();
}

function finalizePluginResult(
  deps: PluginToolDeps,
  details: {
    pluginId: string;
    toolName: string;
    sessionId: string;
    runner: 'script' | 'command';
    command?: string;
    scriptPath?: string;
    result: SafeCommandResult;
  }
): string {
  const output = formatPluginResult(details.result);
  if (details.result.error || details.result.exitCode !== 0) {
    const error = details.result.error || `Exit code ${details.result.exitCode}`;
    const message = output
      ? `Plugin tool error: ${error}\n${output}`
      : `Plugin tool error: ${error}`;
    recordAudit(deps, {
      pluginId: details.pluginId,
      toolName: details.toolName,
      sessionId: details.sessionId,
      status: 'error',
      runner: details.runner,
      command: details.command,
      scriptPath: details.scriptPath,
      exitCode: details.result.exitCode,
      error,
      message,
    });
    return message;
  }

  const message = output || 'Plugin tool completed with no output.';
  recordAudit(deps, {
    pluginId: details.pluginId,
    toolName: details.toolName,
    sessionId: details.sessionId,
    status: 'completed',
    runner: details.runner,
    command: details.command,
    scriptPath: details.scriptPath,
    exitCode: details.result.exitCode,
    message,
  });
  return message;
}
