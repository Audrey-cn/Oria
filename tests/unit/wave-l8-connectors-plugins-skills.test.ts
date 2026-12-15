import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseOriaCoreMcpServerListPayload } from '../../electron/modules/oria-engine/capability-hub-tools';
import { buildOriaCoreComposerMentions } from '../../src/modules/oria-shell/model/oriaCoreComposerMentions';
import { oriaCoreInvalidationBus } from '../../src/modules/oria-shell/model/oriaCoreInvalidationBus';
import { useDesktopSlashCommandCatalog } from '../../src/widgets/composer/hooks/useDesktopSlashCommandCatalog';

afterEach(() => {
  cleanup();
  oriaCoreInvalidationBus.resetForTests();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('Wave L8 capability catalogs', () => {
  it('keeps only the boolean sign-in restriction for managed Graph services', () => {
    const row = {
      name: 'onedrive',
      transport: 'stdio',
      auth: 'oauth',
      browser_sign_in_unavailable: true,
      env: { ORIA_GRAPH_CONNECTION: 'private' },
    };
    const [drive, mail, manual, unrelated, malformed] = parseOriaCoreMcpServerListPayload({
      servers: [
        row,
        { ...row, name: 'microsoft-365' },
        { ...row, auth: null },
        { ...row, name: 'other' },
        { ...row, browser_sign_in_unavailable: 'true' },
      ],
    });
    for (const server of [drive, mail]) {
      expect(server).toMatchObject({ auth: 'oauth', browserSignInUnavailable: true });
      expect(server).not.toHaveProperty('env');
    }
    for (const server of [manual, unrelated, malformed])
      expect(server).not.toHaveProperty('browserSignInUnavailable');
  });

  it('accepts an empty MCP tool filter and preserves header auth', () => {
    expect(
      parseOriaCoreMcpServerListPayload({
        servers: [{ name: 'remote', auth: 'header', tools: {} }],
      })
    ).toEqual([expect.objectContaining({ name: 'remote', tools: null, auth: 'header' })]);
  });

  it('finds a later enabled MCP server before capping matching apps', () => {
    const sources = {
      agents: [],
      apps: [
        'calendar',
        'notes',
        'mail',
        'project-one',
        'project-two',
        'project-three',
        'project-four',
      ].map((name) => ({ name, enabled: true })),
      files: [],
      threads: [],
    };

    expect(
      buildOriaCoreComposerMentions(sources, 'en', 'PROJECT').map(({ label }) => label)
    ).toEqual(['project-one', 'project-two', 'project-three']);
    expect(
      buildOriaCoreComposerMentions(sources, 'en').some(({ label }) => label === 'project-four')
    ).toBe(true);
  });

  it('refreshes slash commands after the shell invalidates skills', async () => {
    vi.useFakeTimers();
    const listSlashCommands = vi
      .fn()
      .mockResolvedValueOnce({ commands: [] })
      .mockResolvedValueOnce({
        commands: [
          {
            command: '/installed-skill',
            description: 'New skill',
            category: 'Skills',
            kind: 'skill',
            usage: 0,
          },
        ],
      });
    vi.stubGlobal('electronAPI', { oriaCore: { listSlashCommands } });
    // The Oria shell's capability controller attaches the shared bus.
    const detach = oriaCoreInvalidationBus.subscribe(['skills'], () => {});
    try {
      const { result } = renderHook(() => useDesktopSlashCommandCatalog('en'));
      await act(async () => {});
      expect(listSlashCommands).toHaveBeenCalledTimes(1);
      expect(result.current).toEqual([]);

      await act(async () => {
        oriaCoreInvalidationBus.emit(['skills']);
        await vi.advanceTimersByTimeAsync(200);
      });

      expect(listSlashCommands).toHaveBeenCalledTimes(2);
      expect(result.current.map(({ command }) => command)).toEqual(['/installed-skill']);
    } finally {
      detach();
    }
  });
});
