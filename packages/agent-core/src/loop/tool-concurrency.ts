/**
 * tool-concurrency — RW-Lock batch partitioning & bounded parallel execution
 * for AgentLoop tool calls.
 *
 * Consecutive pure read-only tools execute concurrently (up to maxConcurrency)
 * while write / shell / mutation tools act as strict serial barriers. Results
 * are always returned in the original call order so tool_use <-> tool_result
 * pairing and prompt-cache determinism remain 100% intact.
 */

export const DEFAULT_MAX_TOOL_CONCURRENCY = 4;
const MAX_TOOL_CONCURRENCY_CAP = 8;

const CONCURRENCY_SAFE_READ_TOOLS = new Set([
  'read_files',
  'search_codebase',
  'search_web',
  'fetch_web_content',
  'search_github_repositories',
  'validate_research_evidence',
  'memory.search',
  'skill.search',
  'skill.load',
  'git.status',
  'git.diff',
  'browser_read_reference',
  'update_focus',
  'update_steps',
]);

export function isConcurrencySafeTool(toolName: string): boolean {
  return CONCURRENCY_SAFE_READ_TOOLS.has(toolName);
}

export interface ToolExecutionBatch<T extends { toolName: string }> {
  mode: 'parallel' | 'serial';
  calls: T[];
}

/**
 * Partition an ordered list of tool calls into alternating parallel read batches
 * and serial exclusive barriers, preserving exact causal order.
 */
export function partitionToolCallsIntoBatches<T extends { toolName: string }>(
  calls: readonly T[]
): ToolExecutionBatch<T>[] {
  const batches: ToolExecutionBatch<T>[] = [];
  for (const call of calls) {
    if (isConcurrencySafeTool(call.toolName)) {
      const prev = batches.at(-1);
      if (prev?.mode === 'parallel') {
        prev.calls.push(call);
      } else {
        batches.push({ mode: 'parallel', calls: [call] });
      }
    } else {
      batches.push({ mode: 'serial', calls: [call] });
    }
  }
  return batches;
}

/**
 * Execute items concurrently with a bounded semaphore while returning results
 * in the exact input index order.
 */
export async function mapWithBoundedConcurrency<T, R>(
  items: readonly T[],
  maxConcurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const limit = Math.min(MAX_TOOL_CONCURRENCY_CAP, Math.max(1, Math.floor(maxConcurrency)));
  if (limit === 1 || items.length === 1) {
    const out: R[] = [];
    for (let i = 0; i < items.length; i += 1) {
      out.push(await worker(items[i], i));
    }
    return out;
  }

  const results = new Array<R>(items.length);
  let cursor = 0;

  const runWorker = async (): Promise<void> => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await worker(items[idx], idx);
    }
  };

  const workerCount = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}
