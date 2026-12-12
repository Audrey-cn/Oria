import { describe, expect, it } from 'vitest';
import { mcpRemovalConfirmation } from '@/features/mcp-config/model/mcpRemoval';

describe('MCP removal confirmation', () => {
  it('names the server and explains that configuration and credentials are deleted', () => {
    const message = mcpRemovalConfirmation('linear-production', 'en');

    expect(message).toContain('linear-production');
    expect(message).toMatch(/configuration/i);
    expect(message).toMatch(/credentials/i);
  });

  it('provides the same warning in Chinese', () => {
    const message = mcpRemovalConfirmation('linear-production', 'zh-CN');

    expect(message).toContain('linear-production');
    expect(message).toContain('配置');
    expect(message).toContain('凭据');
  });
});
