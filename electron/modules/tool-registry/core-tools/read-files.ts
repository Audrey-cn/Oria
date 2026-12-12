import type { AgentTool, AgentToolContext } from '@oria/agent-core';
import { lstat, readFile, realpath, stat } from 'fs/promises';
import path from 'path';

export interface ToolOperationResult {
  query: string;
  result: unknown;
  error?: string;
  success: boolean;
}

interface FileRequest {
  path: string;
  start_line?: number | null;
  end_line?: number | null;
  byte_offset?: number | null;
}

const MAX_READ_LINES = 2_000;
const MAX_READ_CHARS = 48_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeFileRequest(value: unknown): FileRequest | null {
  if (typeof value === 'string') return { path: value };
  if (!isRecord(value)) return null;
  const filePath = value.path ?? value.file_path ?? value.filePath;
  if (typeof filePath !== 'string' || !filePath.trim()) return null;
  const byteOffset = value.byteOffset ?? value.byte_offset;
  return {
    path: filePath,
    start_line: typeof value.start_line === 'number' ? value.start_line : undefined,
    end_line: typeof value.end_line === 'number' ? value.end_line : undefined,
    byte_offset: typeof byteOffset === 'number' ? byteOffset : undefined,
  };
}

export function normalizeFileRequests(input: unknown): FileRequest[] {
  let values: unknown[];
  if (typeof input === 'string') values = [input];
  else if (Array.isArray(input)) values = input;
  else if (isRecord(input)) {
    const candidate = input.files ?? input.file_paths ?? input.paths;
    values = candidate === undefined ? [input] : Array.isArray(candidate) ? candidate : [candidate];
  } else values = [];
  return values.map(normalizeFileRequest).filter((value): value is FileRequest => value !== null);
}

function isInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return (
    relative === '' ||
    (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
  );
}

async function realPathForBoundary(target: string): Promise<string> {
  let cursor = target;
  const suffix: string[] = [];
  for (;;) {
    try {
      return path.join(await realpath(cursor), ...suffix.reverse());
    } catch {
      const parent = path.dirname(cursor);
      if (parent === cursor) return target;
      suffix.push(path.basename(cursor));
      cursor = parent;
    }
  }
}

export async function resolveWorkspacePath(root: string, inputPath: string): Promise<string> {
  const normalizedRoot = await realpath(path.resolve(root));
  const lexicalTarget = path.resolve(normalizedRoot, inputPath);
  if (!isInside(normalizedRoot, lexicalTarget)) {
    throw new Error(`Path is outside the workspace: ${inputPath}`);
  }
  try {
    if ((await lstat(lexicalTarget)).isSymbolicLink()) {
      throw new Error(`Final path must not be a symbolic link: ${inputPath}`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const resolvedTarget = await realPathForBoundary(lexicalTarget);
  if (!isInside(normalizedRoot, resolvedTarget)) {
    throw new Error(`Path is outside the workspace: ${inputPath}`);
  }
  return lexicalTarget;
}

function queryLabel(request: FileRequest): string {
  if (request.byte_offset != null) return `${request.path}@byteOffset=${request.byte_offset}`;
  if (request.start_line == null && request.end_line == null) return request.path;
  return `${request.path}:${request.start_line ?? 1}-${request.end_line ?? ''}`;
}

function readRange(content: string, request: FileRequest): string {
  if (request.byte_offset != null) {
    const offset = request.byte_offset;
    if (!Number.isInteger(offset) || offset < 0) {
      throw new Error('byteOffset must be a non-negative integer');
    }
    const buffer = Buffer.from(content, 'utf8');
    if (offset > buffer.length) {
      throw new Error(`byteOffset ${offset} exceeds file size ${buffer.length}`);
    }
    const remaining = buffer.subarray(offset).toString('utf8');
    const selected = remaining.slice(0, MAX_READ_CHARS);
    if (selected.length === remaining.length) return selected;
    const next = offset + Buffer.byteLength(selected, 'utf8');
    return `${selected}\n[read_files output truncated; nextByteOffset=${next}]`;
  }
  const start = request.start_line ?? 1;
  const end = request.end_line ?? Math.min(content.split('\n').length, start + MAX_READ_LINES - 1);
  if (!Number.isInteger(start) || start < 1 || !Number.isInteger(end) || end < start) {
    throw new Error('line ranges must be positive, inclusive, and ordered');
  }
  const lines = content.split('\n');
  const selected = lines.slice(start - 1, Math.min(end, start + MAX_READ_LINES - 1)).join('\n');
  if (selected.length <= MAX_READ_CHARS) return selected;
  const truncated = selected.slice(0, MAX_READ_CHARS);
  const prefix = start > 1 ? `${lines.slice(0, start - 1).join('\n')}\n` : '';
  const next = Buffer.byteLength(prefix, 'utf8') + Buffer.byteLength(truncated, 'utf8');
  return `${truncated}\n[read_files output truncated; nextByteOffset=${next}]`;
}

export function buildReadFilesTool(root: string): AgentTool {
  return {
    name: 'read_files',
    description:
      'Read one or more text files in the workspace, with optional inclusive one-based line ranges. If output was truncated, pass the reported nextByteOffset as byteOffset to continue from that exact byte.',
    inputSchema: {
      type: 'object',
      properties: {
        files: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              start_line: { type: ['integer', 'null'] },
              end_line: { type: ['integer', 'null'] },
              byteOffset: {
                type: ['integer', 'null'],
                description:
                  'Non-negative UTF-8 byte offset to start reading from, e.g. the nextByteOffset from a truncation footer.',
              },
            },
            required: ['path'],
          },
        },
      },
      required: ['files'],
    },
    timeoutMs: 20_000,
    retryable: true,
    maxRetries: 1,
    execute: async (input: unknown, context: AgentToolContext): Promise<ToolOperationResult[]> => {
      const requests = normalizeFileRequests(input);
      if (requests.length === 0) {
        return [
          {
            query: 'read_files',
            result: '',
            error: 'No valid file paths provided.',
            success: false,
          },
        ];
      }
      return Promise.all(
        requests.map(async (request) => {
          const query = queryLabel(request);
          try {
            if (context.signal?.aborted) throw new Error('File read cancelled.');
            const target = await resolveWorkspacePath(root, request.path);
            const fileStat = await stat(target);
            if (!fileStat.isFile()) throw new Error('Path is not a file.');
            const content = await readFile(target, 'utf8');
            if (context.signal?.aborted) throw new Error('File read cancelled.');
            return { query, result: readRange(content, request), success: true };
          } catch (error) {
            return {
              query,
              result: '',
              error: `Error reading file: ${error instanceof Error ? error.message : String(error)}`,
              success: false,
            };
          }
        })
      );
    },
  };
}
