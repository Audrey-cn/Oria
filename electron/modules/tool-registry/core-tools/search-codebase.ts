import type { AgentTool, AgentToolContext } from '@oria/agent-core';
import { readdir, readFile, stat } from 'fs/promises';
import path from 'path';

import type { ToolOperationResult } from './read-files';

const SKIPPED_DIRECTORIES = new Set([
  '.git',
  '.oria-snapshots',
  '.newcc-snapshots',
  'node_modules',
  'out',
  'release',
  'coverage',
]);
const MAX_FILE_BYTES = 2 * 1024 * 1024;

function normalizeQueries(input: unknown): string[] {
  if (typeof input === 'string') return input.trim() ? [input] : [];
  if (Array.isArray(input))
    return input.filter((item): item is string => typeof item === 'string' && item.length > 0);
  if (input && typeof input === 'object') {
    const queries = (input as Record<string, unknown>).queries;
    if (typeof queries === 'string') return queries ? [queries] : [];
    if (Array.isArray(queries)) {
      return queries.filter((item): item is string => typeof item === 'string' && item.length > 0);
    }
  }
  return [];
}

async function collectFiles(root: string, signal?: AbortSignal): Promise<string[]> {
  const files: string[] = [];
  const pending = [root];
  while (pending.length > 0) {
    if (signal?.aborted) throw new Error('Search cancelled.');
    const directory = pending.pop()!;
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (signal?.aborted) throw new Error('Search cancelled.');
      const target = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name)) pending.push(target);
      } else if (entry.isFile()) {
        files.push(target);
      }
    }
  }
  return files;
}

function truncateMatches(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  const marker = '\n[search_codebase output truncated]\n';
  const available = Math.max(2, maxChars - marker.length);
  const head = Math.ceil(available * 0.7);
  return `${value.slice(0, head)}${marker}${value.slice(value.length - (available - head))}`;
}

export function buildSearchCodebaseTool(
  root: string,
  options: { maxResults?: number; maxOutputChars?: number } = {}
): AgentTool {
  const maxResults = options.maxResults ?? 20;
  const maxOutputChars = options.maxOutputChars ?? 16_000;
  return {
    name: 'search_codebase',
    description:
      'Search the workspace with one or more regular expressions. Results include relative file paths and line numbers.',
    inputSchema: {
      type: 'object',
      properties: {
        queries: { type: 'array', items: { type: 'string' } },
      },
      required: ['queries'],
    },
    timeoutMs: 60_000,
    retryable: true,
    maxRetries: 1,
    execute: async (input: unknown, context: AgentToolContext): Promise<ToolOperationResult[]> => {
      const queries = normalizeQueries(input);
      if (queries.length === 0) {
        return [
          {
            query: 'search_codebase',
            result: '',
            error: 'No search queries provided.',
            success: false,
          },
        ];
      }

      let files: string[];
      try {
        files = await collectFiles(root, context.signal);
      } catch (error) {
        return queries.map((query) => ({
          query,
          result: '',
          error: error instanceof Error ? error.message : String(error),
          success: false,
        }));
      }

      return Promise.all(
        queries.map(async (query): Promise<ToolOperationResult> => {
          let expression: RegExp;
          try {
            expression = new RegExp(query, 'g');
          } catch (error) {
            return {
              query,
              result: '',
              error: `Invalid regex: ${error instanceof Error ? error.message : String(error)}`,
              success: false,
            };
          }

          const matches: string[] = [];
          try {
            for (const file of files) {
              if (context.signal?.aborted) throw new Error('Search cancelled.');
              if ((await stat(file)).size > MAX_FILE_BYTES) continue;
              let content: string;
              try {
                content = await readFile(file, 'utf8');
              } catch {
                continue;
              }
              if (content.includes('\0')) continue;
              const lines = content.split('\n');
              for (let index = 0; index < lines.length; index += 1) {
                expression.lastIndex = 0;
                if (expression.test(lines[index])) {
                  matches.push(`${path.relative(root, file)}:${index + 1}:${lines[index]}`);
                  if (matches.length >= maxResults) break;
                }
              }
              if (matches.length >= maxResults) break;
            }
            return {
              query,
              result:
                matches.length === 0
                  ? 'No matches found.'
                  : truncateMatches(matches.join('\n'), maxOutputChars),
              success: true,
            };
          } catch (error) {
            return {
              query,
              result: '',
              error: `Search failed: ${error instanceof Error ? error.message : String(error)}`,
              success: false,
            };
          }
        })
      );
    },
  };
}
