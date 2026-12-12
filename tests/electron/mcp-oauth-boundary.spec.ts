import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { launchElectronApp } from './electron-launch';

test('real Electron owns OAuth identity, exposes sanitized state, rotates by resource and clears truthfully', async () => {
  const launched = await launchElectronApp();
  try {
    const { page, userDataDir } = launched;
    const apiShape = await page.evaluate(() => ({
      complete: 'completeOAuth' in (window.electronAPI?.mcp ?? {}),
      cancel: typeof window.electronAPI?.mcp?.cancelOAuth,
    }));
    expect(apiShape).toEqual({ complete: false, cancel: 'function' });

    await page.evaluate(async () => {
      const api = window.electronAPI?.mcp;
      if (!api) throw new Error('MCP desktop API unavailable.');
      await api.addServer('q5-linear', {
        type: 'streamableHttp',
        url: 'https://mcp.linear.app/mcp',
        auth: { kind: 'oauth' },
      });
    });

    const first = await expect
      .poll(async () =>
        page.evaluate(async () => {
          const snapshot = await window.electronAPI!.mcp!.getConnections();
          return snapshot.connections.find((entry) => entry.server.name === 'q5-linear');
        })
      )
      .toMatchObject({
        auth: {
          state: expect.stringMatching(/auth-required|error/),
          canAuthorize: true,
          canCancel: false,
        },
      });
    void first;

    const rendererJson = await page.evaluate(async () =>
      JSON.stringify(await window.electronAPI!.mcp!.getConnections())
    );
    expect(rendererJson).not.toContain('credentialRef');
    expect(rendererJson).not.toMatch(
      /access_token|refresh_token|codeVerifier|authorization_endpoint/
    );

    const settingsPath = join(userDataDir, 'mcp-settings.json');
    const settingsBefore = JSON.parse(await readFile(settingsPath, 'utf8')) as {
      mcpServers: Record<string, { auth?: { credentialRef: string } }>;
    };
    const firstRef = settingsBefore.mcpServers['q5-linear']?.auth?.credentialRef;
    expect(firstRef).toMatch(/^[0-9a-f-]{36}$/i);

    await page.evaluate(async () => {
      await window.electronAPI!.mcp!.updateServer(
        'q5-linear',
        { type: 'streamableHttp', url: 'https://mcp.linear.app/mcp' },
        'q5-linear-renamed'
      );
    });
    const renamed = JSON.parse(await readFile(settingsPath, 'utf8')) as typeof settingsBefore;
    expect(renamed.mcpServers['q5-linear-renamed']?.auth?.credentialRef).toBe(firstRef);

    await page.evaluate(async () => {
      await window.electronAPI!.mcp!.updateServer('q5-linear-renamed', {
        type: 'streamableHttp',
        url: 'https://mcp.linear.app/mcp?workspace=q5',
      });
    });
    const rotated = JSON.parse(await readFile(settingsPath, 'utf8')) as typeof settingsBefore;
    const rotatedRef = rotated.mcpServers['q5-linear-renamed']?.auth?.credentialRef;
    expect(rotatedRef).toMatch(/^[0-9a-f-]{36}$/i);
    expect(rotatedRef).not.toBe(firstRef);

    const clear = await page.evaluate(async () =>
      window.electronAPI!.mcp!.clearOAuth('q5-linear-renamed')
    );
    expect(clear).toEqual({ ok: true, localDeleted: false, remoteRevoked: false });
    const remove = await page.evaluate(async () =>
      window.electronAPI!.mcp!.removeServer('q5-linear-renamed')
    );
    expect(remove).toMatchObject({ ok: true, remoteRevoked: false });
  } finally {
    await launched.cleanup();
  }
});
