import { describe, it, expect } from 'vitest';
import {
  isConcurrencySafeTool,
  mapWithBoundedConcurrency,
  partitionToolCallsIntoBatches,
} from './tool-concurrency';

describe('RW-Lock tool-concurrency scheduler', () => {
  it('partitions consecutive read-only tools into parallel batches separated by serial write barriers', () => {
    expect(isConcurrencySafeTool('read_files')).toBe(true);
    expect(isConcurrencySafeTool('search_web')).toBe(true);
    expect(isConcurrencySafeTool('edit_file')).toBe(false);
    expect(isConcurrencySafeTool('run_commands')).toBe(false);

    const batches = partitionToolCallsIntoBatches([
      { id: 1, toolName: 'read_files' },
      { id: 2, toolName: 'search_codebase' },
      { id: 3, toolName: 'search_web' },
      { id: 4, toolName: 'edit_file' },
      { id: 5, toolName: 'read_files' },
      { id: 6, toolName: 'fetch_web_content' },
    ]);

    expect(batches).toEqual([
      {
        mode: 'parallel',
        calls: [
          { id: 1, toolName: 'read_files' },
          { id: 2, toolName: 'search_codebase' },
          { id: 3, toolName: 'search_web' },
        ],
      },
      { mode: 'serial', calls: [{ id: 4, toolName: 'edit_file' }] },
      {
        mode: 'parallel',
        calls: [
          { id: 5, toolName: 'read_files' },
          { id: 6, toolName: 'fetch_web_content' },
        ],
      },
    ]);
  });

  it('executes parallel read calls with bounded concurrency, preserves exact order, and achieves wall-clock speedup', async () => {
    let inflight = 0;
    let peak = 0;
    const t0 = Date.now();

    const results = await mapWithBoundedConcurrency([40, 20, 30, 10], 4, async (delayMs, idx) => {
      inflight += 1;
      peak = Math.max(peak, inflight);
      await new Promise((r) => setTimeout(r, delayMs));
      inflight -= 1;
      return `item-${idx}`;
    });

    const elapsed = Date.now() - t0;
    expect(results).toEqual(['item-0', 'item-1', 'item-2', 'item-3']);
    expect(peak).toBe(4);
    // Serial sum would be >=100ms; parallel should finish well under 85ms
    expect(elapsed).toBeLessThan(90);
  });
});
