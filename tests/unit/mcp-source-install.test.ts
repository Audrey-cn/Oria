import { describe, expect, it, vi } from 'vitest';
import { installMcpSource } from '@/features/mcp-config/model/mcpSourceInstall';

const entry = {
  name: 'remote-oauth',
  config: { type: 'streamableHttp' as const, url: 'https://oauth.example/mcp' },
};

describe('MCP source installation', () => {
  it('rolls back a newly added source when OAuth initiation fails', async () => {
    const api = {
      addServer: vi.fn().mockResolvedValue({ ok: true }),
      initiateOAuth: vi.fn().mockRejectedValue(new Error('OAuth unavailable')),
      removeServer: vi.fn().mockResolvedValue({ ok: true }),
    };

    await expect(installMcpSource(entry, true, api)).rejects.toThrow('OAuth unavailable');

    expect(api.removeServer).toHaveBeenCalledWith('remote-oauth');
  });

  it('does not remove an existing source when the initial add is rejected', async () => {
    const api = {
      addServer: vi.fn().mockRejectedValue(new Error('Name already exists')),
      initiateOAuth: vi.fn(),
      removeServer: vi.fn(),
    };

    await expect(installMcpSource(entry, true, api)).rejects.toThrow('Name already exists');

    expect(api.initiateOAuth).not.toHaveBeenCalled();
    expect(api.removeServer).not.toHaveBeenCalled();
  });

  it('fails closed before adding when the OAuth bridge is unavailable', async () => {
    const api = {
      addServer: vi.fn(),
      removeServer: vi.fn(),
    };

    await expect(installMcpSource(entry, true, api)).rejects.toThrow(/OAuth is unavailable/i);

    expect(api.addServer).not.toHaveBeenCalled();
    expect(api.removeServer).not.toHaveBeenCalled();
  });
});
