import type { AgentTool, AgentToolContext } from '@oria/agent-core';
import { mkdir, readFile, rm, unlink, writeFile } from 'fs/promises';
import path from 'path';

import { changeTrackerService } from '../../change-tracker';
import type { ChangeSnapshot, ChangeSummary } from '../../change-tracker/types';
import { resolveWorkspacePath, type ToolOperationResult } from './read-files';

export interface ChangeTrackerPort {
  capture(rootPath: string): Promise<ChangeSnapshot | undefined>;
  diff(before: ChangeSnapshot | undefined): Promise<ChangeSummary | undefined>;
}

type PatchAction =
  | { kind: 'add'; filePath: string; lines: string[] }
  | { kind: 'delete'; filePath: string }
  | { kind: 'update'; filePath: string; hunks: string[][] };

function patchInput(input: unknown): string {
  if (typeof input === 'string') return input;
  if (
    input &&
    typeof input === 'object' &&
    typeof (input as Record<string, unknown>).input === 'string'
  ) {
    return (input as Record<string, string>).input;
  }
  return '';
}

function parsePatch(input: string): PatchAction[] {
  const lines = input.replace(/\r\n/g, '\n').split('\n');
  if (lines[0] !== '*** Begin Patch') throw new Error('Patch must start with *** Begin Patch.');
  const endIndex = lines.lastIndexOf('*** End Patch');
  if (endIndex < 1 || lines.slice(endIndex + 1).some((line) => line.trim())) {
    throw new Error('Patch must end with *** End Patch.');
  }

  const actions: PatchAction[] = [];
  let index = 1;
  while (index < endIndex) {
    const header = lines[index];
    const match = /^\*\*\* (Add|Update|Delete) File: (.+)$/.exec(header);
    if (!match) throw new Error(`Malformed patch action at line ${index + 1}.`);
    const filePath = match[2].trim();
    if (!filePath) throw new Error(`Patch action at line ${index + 1} has no path.`);
    index += 1;
    const body: string[] = [];
    while (index < endIndex && !/^\*\*\* (Add|Update|Delete) File: /.test(lines[index])) {
      body.push(lines[index]);
      index += 1;
    }

    if (match[1] === 'Add') {
      if (body.length === 0 || body.some((line) => !line.startsWith('+'))) {
        throw new Error(`Add File body for ${filePath} must contain only + lines.`);
      }
      actions.push({ kind: 'add', filePath, lines: body.map((line) => line.slice(1)) });
    } else if (match[1] === 'Delete') {
      if (body.some((line) => line.trim()))
        throw new Error(`Delete File body for ${filePath} must be empty.`);
      actions.push({ kind: 'delete', filePath });
    } else {
      const hunks: string[][] = [];
      let current: string[] | undefined;
      for (const line of body) {
        if (line.startsWith('@@')) {
          if (current) hunks.push(current);
          current = [];
          continue;
        }
        if (!current) throw new Error(`Update File ${filePath} must contain an @@ hunk.`);
        if (line === '*** End of File') continue;
        if (!/^[- +]/.test(line)) throw new Error(`Malformed hunk line in ${filePath}: ${line}`);
        current.push(line);
      }
      if (current) hunks.push(current);
      if (hunks.length === 0 || hunks.some((hunk) => hunk.length === 0)) {
        throw new Error(`Update File ${filePath} must contain a non-empty @@ hunk.`);
      }
      actions.push({ kind: 'update', filePath, hunks });
    }
  }
  if (actions.length === 0) throw new Error('Patch contains no file actions.');
  return actions;
}

function applyHunk(content: string, hunk: string[], filePath: string): string {
  const oldText = hunk
    .filter((line) => line[0] === ' ' || line[0] === '-')
    .map((line) => line.slice(1))
    .join('\n');
  const newText = hunk
    .filter((line) => line[0] === ' ' || line[0] === '+')
    .map((line) => line.slice(1))
    .join('\n');
  if (!oldText) throw new Error(`Update hunk for ${filePath} has no context or removed text.`);
  const first = content.indexOf(oldText);
  if (first < 0) throw new Error(`Update hunk context was not found in ${filePath}.`);
  if (content.indexOf(oldText, first + oldText.length) >= 0) {
    throw new Error(`Update hunk context is ambiguous in ${filePath}.`);
  }
  return `${content.slice(0, first)}${newText}${content.slice(first + oldText.length)}`;
}

export function buildApplyPatchTool(
  root: string,
  options: { changeTracker?: ChangeTrackerPort } = {}
): AgentTool {
  const tracker = options.changeTracker ?? changeTrackerService;
  return {
    name: 'apply_patch',
    description:
      'Modify workspace files using the canonical *** Begin Patch / Add, Update, Delete File / *** End Patch grammar.',
    inputSchema: {
      type: 'object',
      properties: { input: { type: 'string' } },
      required: ['input'],
    },
    timeoutMs: 30_000,
    retryable: false,
    maxRetries: 0,
    execute: async (input: unknown, context: AgentToolContext): Promise<ToolOperationResult> => {
      try {
        if (context.signal?.aborted) throw new Error('Patch cancelled.');
        const actions = parsePatch(patchInput(input));
        const pending = new Map<string, string | null>();
        const originals = new Map<string, string | null>();
        const displayPaths = new Map<string, string>();

        for (const action of actions) {
          const target = await resolveWorkspacePath(root, action.filePath);
          displayPaths.set(target, action.filePath);
          if (context.signal?.aborted) throw new Error('Patch cancelled.');
          if (!originals.has(target)) {
            try {
              originals.set(target, await readFile(target, 'utf8'));
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
              originals.set(target, null);
            }
          }
          const current = pending.has(target) ? pending.get(target) : originals.get(target);
          if (action.kind === 'add') {
            if (current !== null) {
              throw new Error(`File already exists: ${action.filePath}`);
            }
            pending.set(target, `${action.lines.join('\n')}\n`);
          } else if (action.kind === 'delete') {
            if (current === null) {
              throw new Error(`File does not exist: ${action.filePath}`);
            }
            pending.set(target, null);
          } else {
            let content = current;
            if (content === null) throw new Error(`Cannot update deleted file: ${action.filePath}`);
            if (content === undefined) throw new Error(`File does not exist: ${action.filePath}`);
            for (const hunk of action.hunks) content = applyHunk(content, hunk, action.filePath);
            pending.set(target, content);
          }
        }

        const before = await tracker.capture(root);
        if (context.signal?.aborted) throw new Error('Patch cancelled.');
        const attempted: string[] = [];
        try {
          for (const [target, content] of pending) {
            attempted.push(target);
            if (content === null) await unlink(target);
            else {
              await mkdir(path.dirname(target), { recursive: true });
              await writeFile(target, content, 'utf8');
            }
          }
        } catch (writeError) {
          const rollbackErrors: string[] = [];
          for (const target of attempted.reverse()) {
            try {
              const original = originals.get(target);
              if (original === null) await rm(target, { force: true });
              else if (original !== undefined) {
                await mkdir(path.dirname(target), { recursive: true });
                await writeFile(target, original, 'utf8');
              }
            } catch (rollbackError) {
              rollbackErrors.push(
                `${displayPaths.get(target) ?? target}: ${rollbackError instanceof Error ? rollbackError.message : String(rollbackError)}`
              );
            }
          }
          const writeMessage =
            writeError instanceof Error ? writeError.message : String(writeError);
          const rollbackMessage =
            rollbackErrors.length > 0 ? ` Rollback errors: ${rollbackErrors.join('; ')}` : '';
          throw new Error(`Patch write failed: ${writeMessage}.${rollbackMessage}`);
        }
        let summary: ChangeSummary | undefined;
        let diffWarning: string | undefined;
        try {
          summary = await tracker.diff(before);
        } catch (error) {
          diffWarning = `Change tracking warning: ${error instanceof Error ? error.message : String(error)}`;
        }
        const changed = [...pending.keys()].map(
          (target) => displayPaths.get(target) ?? path.relative(root, target)
        );
        const result = [
          `Applied patch to ${changed.length} file${changed.length === 1 ? '' : 's'}: ${changed.join(', ')}`,
          summary?.summaryText,
          diffWarning,
        ]
          .filter(Boolean)
          .join('\n');
        return { query: 'apply_patch', result, success: true };
      } catch (error) {
        return {
          query: 'apply_patch',
          result: '',
          error: `apply_patch failed: ${error instanceof Error ? error.message : String(error)}`,
          success: false,
        };
      }
    },
  };
}
