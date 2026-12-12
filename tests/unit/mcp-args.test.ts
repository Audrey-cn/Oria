import { describe, expect, it } from 'vitest';
import { formatMcpArgs, parseMcpArgs } from '@/features/mcp-config/model/mcpArgs';

describe('MCP argument editing', () => {
  it('round-trips arguments containing spaces, quotes, and empty values', () => {
    const args = ['--root', '/A folder', '--label', 'say "hello"', ''];

    expect(parseMcpArgs(formatMcpArgs(args))).toEqual(args);
  });

  it('accepts a JSON string array and rejects other JSON values', () => {
    expect(parseMcpArgs('["--port", "3000"]')).toEqual(['--port', '3000']);
    expect(() => parseMcpArgs('{"port":3000}')).toThrow(/JSON array/i);
    expect(() => parseMcpArgs('["ok", 3000]')).toThrow(/strings/i);
  });
});
