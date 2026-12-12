import { existsSync } from 'fs';
import { basename, isAbsolute, resolve } from 'path';
import { parseCommandLine } from '../../../shared/safe-command';
import { normalizeCommandInput, renderCommandForExecution } from '../../../shared/command-input';
import type { AgentKernelEvent } from './types';

type ArtifactEvent = Extract<AgentKernelEvent, { type: 'artifact' }>;
type GatewayRequest = Extract<AgentKernelEvent, { type: 'tool_gateway:request' }>;

interface PendingTool {
  toolName: string;
  input?: Record<string, unknown>;
}

export interface FileArtifactTracker {
  observe(event: AgentKernelEvent): void;
  recordGatewaySuccess(event: GatewayRequest, output: unknown): void;
  finalArtifacts(): ArtifactEvent[];
}

const WRITE_TOOL_NAMES = new Set([
  'editor',
  'filesystemwrite',
  'writefile',
  'writetofile',
  'writetextfile',
  'createfile',
]);

function normalizedToolName(toolName: string): string {
  return toolName.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function pathFromWriteInput(input: Record<string, unknown> | undefined): string | undefined {
  const value = [input?.path, input?.filePath, input?.targetPath].find(
    (candidate): candidate is string => typeof candidate === 'string' && candidate.trim().length > 0
  );
  return value?.trim();
}

function outputReportsFailure(output: unknown): boolean {
  return typeof output === 'string' && /(?:^|\n)success:\s*false(?:\n|$)/i.test(output);
}

function commandSucceeded(command: string, output: unknown): boolean {
  if (typeof output !== 'string') return false;
  return output
    .split(/\r?\n\s*\r?\n/)
    .some(
      (block) =>
        block.trimStart().startsWith(command) && /(?:^|\n)success:\s*true(?:\n|$)/i.test(block)
    );
}

function renameFromCommand(command: string): { source: string; target: string } | undefined {
  const parsed = parseCommandLine(command);
  if (!parsed.ok || basename(parsed.command) !== 'mv' || parsed.args.length !== 2) return undefined;
  const [source, target] = parsed.args;
  if (!isAbsolute(source) || !isAbsolute(target)) return undefined;
  return { source, target };
}

export function createFileArtifactTracker({
  basePath,
  pathExists = existsSync,
}: {
  basePath?: string;
  pathExists?: (path: string) => boolean;
} = {}): FileArtifactTracker {
  const activeTools = new Map<string, PendingTool>();
  const paths = new Set<string>();

  const recordSuccessfulTool = (
    toolName: string,
    input: Record<string, unknown> | undefined,
    output: unknown
  ) => {
    if (outputReportsFailure(output)) return;

    if (WRITE_TOOL_NAMES.has(normalizedToolName(toolName))) {
      const path = pathFromWriteInput(input);
      if (path) paths.add(isAbsolute(path) ? path : basePath ? resolve(basePath, path) : path);
      return;
    }

    if (normalizedToolName(toolName) !== 'runcommands') return;
    const commands = normalizeCommandInput(input);
    for (const commandInput of commands) {
      const command = renderCommandForExecution(commandInput);
      if (!commandSucceeded(command, output)) continue;
      const rename = renameFromCommand(command);
      if (!rename) continue;
      paths.delete(rename.source);
      paths.add(rename.target);
    }
  };

  return {
    observe(event) {
      if (event.type === 'tool_call:start') {
        activeTools.set(event.toolUseId, { toolName: event.toolName, input: event.input });
        return;
      }
      if (event.type === 'tool_call:error') {
        if (event.toolUseId) activeTools.delete(event.toolUseId);
        return;
      }
      if (event.type !== 'tool_call:complete') return;
      const pending = activeTools.get(event.toolUseId);
      activeTools.delete(event.toolUseId);
      if (!pending) return;
      recordSuccessfulTool(pending.toolName, pending.input, event.output);
    },

    recordGatewaySuccess(event, output) {
      recordSuccessfulTool(event.toolName, event.input, output);
    },

    finalArtifacts() {
      return [...paths]
        .filter((path) => pathExists(path))
        .map((path) => ({
          type: 'artifact' as const,
          kind: 'file' as const,
          value: path,
          title: basename(path) || path,
        }));
    },
  };
}
