import type { AgentTool, AgentToolContext } from '@oria/agent-core';
import { readFile, writeFile } from 'fs/promises';
import path from 'path';

import { changeTrackerService } from '../../change-tracker';
import type { ChangeSummary } from '../../change-tracker/types';
import type { ChangeTrackerPort } from './apply-patch';
import { resolveWorkspacePath } from './read-files';

export interface EditFileOperation {
  target: string;
  replacement: string;
}

export type EditFileResult =
  | {
      success: true;
      path: string;
      appliedEdits: number;
      replacements: number;
      linesChanged: number;
      note?: string;
      changes?: ChangeSummary;
    }
  | {
      success: false;
      error: string;
    };

interface MatchedSpan {
  start: number;
  end: number;
  replacement: string;
  editIndex: number;
}

function lineNumberAt(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i += 1) {
    if (text[i] === '\n') line += 1;
  }
  return line;
}

function findAllOccurrences(haystack: string, needle: string): number[] {
  const offsets: number[] = [];
  let cursor = 0;
  while (cursor <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, cursor);
    if (idx < 0) break;
    offsets.push(idx);
    cursor = idx + needle.length;
  }
  return offsets;
}

/**
 * When an exact match fails, look for a trimmed-line match to help the model
 * recover from indentation or trailing-whitespace mismatches without guessing.
 */
function findTrimmedHint(content: string, target: string): string | undefined {
  const contentLines = content.split('\n');
  const targetLines = target
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (targetLines.length === 0) return undefined;

  const trimmedContent = contentLines.map((line) => line.trim());

  // 1. Try matching the full sequence of non-empty trimmed target lines.
  for (let i = 0; i <= trimmedContent.length - targetLines.length; i += 1) {
    let matched = true;
    for (let j = 0; j < targetLines.length; j += 1) {
      if (trimmedContent[i + j] !== targetLines[j]) {
        matched = false;
        break;
      }
    }
    if (matched) {
      return `Hint: trimmed lines match around line ${i + 1} (check indentation or whitespace).`;
    }
  }

  // 2. Fall back to locating the first non-empty trimmed target line.
  const firstLine = targetLines[0];
  const firstIdx = trimmedContent.findIndex((line) => line === firstLine);
  if (firstIdx >= 0) {
    return `Hint: first non-empty target line matches trimmed text at line ${firstIdx + 1} (re-read the surrounding lines before retrying).`;
  }

  return undefined;
}

/**
 * When exact matching finds nothing, locate a contiguous block whose lines differ
 * only in leading/trailing whitespace. Only a single unambiguous block is accepted,
 * and only for substantive targets, so short tokens never silently misfire.
 */
function findUniqueTrimmedBlock(
  content: string,
  target: string
): { start: number; end: number } | undefined {
  const targetLines = target.split('\n');
  const nonEmptyLines = targetLines.filter((line) => line.trim().length > 0).length;
  if (nonEmptyLines < 2 && target.replace(/\s/g, '').length < 12) return undefined;

  const trimmedContent = content.split('\n').map((line) => line.trim());
  const trimmedTarget = targetLines.map((line) => line.trim());
  const starts: number[] = [];
  for (let i = 0; i + trimmedTarget.length <= trimmedContent.length; i += 1) {
    let matched = true;
    for (let j = 0; j < trimmedTarget.length; j += 1) {
      if (trimmedContent[i + j] !== trimmedTarget[j]) {
        matched = false;
        break;
      }
    }
    if (matched) starts.push(i);
  }
  if (starts.length !== 1) return undefined;

  const lineStarts = [0];
  for (let i = 0; i < content.length; i += 1) {
    if (content[i] === '\n') lineStarts.push(i + 1);
  }
  const startLine = starts[0];
  const start = lineStarts[startLine];
  const afterBlock = startLine + trimmedTarget.length;
  const end = afterBlock < lineStarts.length ? lineStarts[afterBlock] - 1 : content.length;
  return { start, end };
}

function countChangedLines(before: string, after: string): number {
  const beforeLines = before.split('\n');
  const afterLines = after.split('\n');
  let prefix = 0;
  const minLen = Math.min(beforeLines.length, afterLines.length);
  while (prefix < minLen && beforeLines[prefix] === afterLines[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    beforeLines[beforeLines.length - 1 - suffix] === afterLines[afterLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  const removed = beforeLines.length - prefix - suffix;
  const added = afterLines.length - prefix - suffix;
  return Math.max(removed, added);
}

function parseEditOperations(input: Record<string, unknown>): {
  edits?: EditFileOperation[];
  error?: string;
} {
  const hasSingle = input.target !== undefined || input.replacement !== undefined;
  const hasBatch = input.edits !== undefined;

  if (hasSingle && hasBatch) {
    return { error: 'Provide either target/replacement OR edits, not both.' };
  }

  if (hasBatch) {
    if (!Array.isArray(input.edits) || input.edits.length === 0) {
      return { error: 'edits must be a non-empty array of { target, replacement } pairs.' };
    }
    const parsed: EditFileOperation[] = [];
    for (let i = 0; i < input.edits.length; i += 1) {
      const item = input.edits[i];
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        return { error: `edits[${i}] must be an object with string target and replacement.` };
      }
      const rec = item as Record<string, unknown>;
      if (typeof rec.target !== 'string' || rec.target.length === 0) {
        return { error: `edits[${i}].target must be a non-empty string.` };
      }
      if (typeof rec.replacement !== 'string') {
        return { error: `edits[${i}].replacement must be a string.` };
      }
      parsed.push({ target: rec.target, replacement: rec.replacement });
    }
    return { edits: parsed };
  }

  if (typeof input.target !== 'string' || input.target.length === 0) {
    return { error: 'target must be a non-empty string (or provide edits).' };
  }
  if (typeof input.replacement !== 'string') {
    return { error: 'replacement must be a string (use "" to delete target).' };
  }
  return { edits: [{ target: input.target, replacement: input.replacement }] };
}

export function buildEditFileTool(
  cwd: string,
  options: { changeTracker?: ChangeTrackerPort } = {}
): AgentTool {
  const tracker = options.changeTracker ?? changeTrackerService;

  return {
    name: 'edit_file',
    description:
      'Perform exact anchor-matched text edits on an existing workspace file without diff line-number arithmetic. Supports a single { target, replacement } or an atomic { edits: [{ target, replacement }, ...] } batch. All edits are validated against the original file before writing (all-or-nothing) and preserve CRLF/LF line endings. A target with no exact match is auto-healed only when its indentation/whitespace-insensitive lines match exactly one contiguous block.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Workspace-relative or absolute path to the existing file to edit.',
        },
        target: {
          type: 'string',
          description:
            'Exact text to replace (including whitespace). Required unless edits is provided.',
        },
        replacement: {
          type: 'string',
          description:
            'Drop-in replacement for target (use "" to delete target). Required when target is provided.',
        },
        edits: {
          type: 'array',
          description:
            'Atomic list of non-overlapping { target, replacement } edits evaluated against the original file.',
          items: {
            type: 'object',
            properties: {
              target: { type: 'string' },
              replacement: { type: 'string' },
            },
            required: ['target', 'replacement'],
          },
        },
        replaceAll: {
          type: 'boolean',
          description:
            'When false (default), each target must match uniquely; when true, every non-overlapping occurrence is replaced.',
        },
      },
      required: ['path'],
    },
    timeoutMs: 30_000,
    execute: async (rawInput: unknown, _context: AgentToolContext): Promise<EditFileResult> => {
      const input =
        rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput)
          ? (rawInput as Record<string, unknown>)
          : {};
      const rawPath = typeof input.path === 'string' ? input.path.trim() : '';
      if (!rawPath) {
        return { success: false, error: 'path is required.' };
      }

      const parsedEdits = parseEditOperations(input);
      if (parsedEdits.error || !parsedEdits.edits) {
        return { success: false, error: parsedEdits.error ?? 'Invalid edit_file arguments.' };
      }

      const replaceAll = input.replaceAll === true;

      try {
        const resolved = await resolveWorkspacePath(cwd, rawPath);
        const rawContent = await readFile(resolved, 'utf8');
        const usesCrlf = rawContent.includes('\r\n');
        const normalizedContent = usesCrlf ? rawContent.replace(/\r\n/g, '\n') : rawContent;

        const errors: string[] = [];
        const spans: MatchedSpan[] = [];
        let healedEdits = 0;

        for (let i = 0; i < parsedEdits.edits.length; i += 1) {
          const edit = parsedEdits.edits[i];
          const normalizedTarget = edit.target.replace(/\r\n/g, '\n');
          const normalizedReplacement = edit.replacement.replace(/\r\n/g, '\n');
          const offsets = findAllOccurrences(normalizedContent, normalizedTarget);

          if (offsets.length === 0) {
            const healed = findUniqueTrimmedBlock(normalizedContent, normalizedTarget);
            if (healed) {
              spans.push({
                start: healed.start,
                end: healed.end,
                replacement: normalizedReplacement,
                editIndex: i,
              });
              healedEdits += 1;
              continue;
            }
            const hint = findTrimmedHint(normalizedContent, normalizedTarget);
            errors.push(
              `Edit #${i + 1}: target text not found in ${path.relative(cwd, resolved) || rawPath}.${hint ? ` ${hint}` : ''}`
            );
            continue;
          }

          if (offsets.length > 1 && !replaceAll) {
            const lines = offsets.map((off) => lineNumberAt(normalizedContent, off)).join(', ');
            errors.push(
              `Edit #${i + 1}: target matched ${offsets.length} times (lines ${lines}). Include more surrounding context to make it unique, or set replaceAll: true.`
            );
            continue;
          }

          for (const start of offsets) {
            spans.push({
              start,
              end: start + normalizedTarget.length,
              replacement: normalizedReplacement,
              editIndex: i,
            });
          }
        }

        if (errors.length > 0) {
          return {
            success: false,
            error: `edit_file aborted with no changes written:\n${errors.join('\n')}`,
          };
        }

        // Sort ascending to check for overlapping spans across edits.
        const sortedAsc = [...spans].sort((a, b) => a.start - b.start || a.end - b.end);
        for (let i = 1; i < sortedAsc.length; i += 1) {
          const prev = sortedAsc[i - 1];
          const curr = sortedAsc[i];
          if (prev.end > curr.start) {
            return {
              success: false,
              error: `edit_file aborted with no changes written: Edit #${prev.editIndex + 1} and Edit #${curr.editIndex + 1} overlap around line ${lineNumberAt(normalizedContent, curr.start)}. Combine neighboring changes into a single edit.`,
            };
          }
        }

        // Apply from back to front so earlier offsets remain exact.
        let updatedNormalized = normalizedContent;
        for (let i = sortedAsc.length - 1; i >= 0; i -= 1) {
          const span = sortedAsc[i];
          updatedNormalized =
            updatedNormalized.slice(0, span.start) +
            span.replacement +
            updatedNormalized.slice(span.end);
        }

        const finalContent = usesCrlf
          ? updatedNormalized.replace(/\n/g, '\r\n')
          : updatedNormalized;

        const before = await tracker.capture(cwd).catch(() => undefined);
        await writeFile(resolved, finalContent, 'utf8');
        const changes = await tracker.diff(before).catch(() => undefined);

        return {
          success: true,
          path: path.relative(cwd, resolved) || path.basename(resolved),
          appliedEdits: parsedEdits.edits.length,
          replacements: sortedAsc.length,
          linesChanged: countChangedLines(normalizedContent, updatedNormalized),
          ...(healedEdits > 0
            ? { note: `healed whitespace mismatch on ${healedEdits} edit(s)` }
            : {}),
          ...(changes ? { changes } : {}),
        };
      } catch (error) {
        return {
          success: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    },
  };
}
