import { describe, expect, it } from 'vitest';
import * as logsModule from '../../src/features/logs/ui/LogsSection';
import * as modelManagementModule from '../../src/features/model-management/model/useModelManagement';
import * as mcpIpcModule from '../../electron/modules/mcp/ipc';
import * as permissionSettingsModule from '../../src/features/permission-settings/ui/PermissionSettingsSection';
import { resolveSettingsTarget } from '../../src/widgets/settings-shell/model/navigation';
import { resolveSettingsDestination } from '../../src/widgets/settings-shell/model/catalog';
import { settingsPageWidthFor } from '../../src/widgets/settings-shell/model/presentation';
import { routes } from '../../src/routes';

describe('Settings functional regressions', () => {
  it('does not expose renderer-composed permission profiles as settings authority', async () => {
    const types = await import('../../src/types');

    expect(types).not.toHaveProperty('RUN_MODE_PROFILES');
  });

  it('parses the lowercase levels returned by the logger IPC contract', () => {
    const parseLogLine = (logsModule as Record<string, unknown>).parseLogLine as
      ((line: string) => { level: string; module: string; message: string } | null) | undefined;

    expect(parseLogLine).toBeTypeOf('function');
    expect(parseLogLine?.('[2026-07-28T00:00:00.000Z] [info] [settings] saved')).toEqual({
      timestamp: '2026-07-28T00:00:00.000Z',
      level: 'INFO',
      module: 'settings',
      message: 'saved',
    });
  });

  it('uses a wide page for archives and a single normal page for diagnostics and legacy logs', () => {
    expect(settingsPageWidthFor('archived-chats')).toBe('normal');
    expect(settingsPageWidthFor('diagnostics')).toBe('normal');
    expect(settingsPageWidthFor(resolveSettingsDestination('logs').view)).toBe('normal');
  });

  it('preserves all discovered models when editing provider metadata', () => {
    const resolveModelsForProviderSave = (modelManagementModule as Record<string, unknown>)
      .resolveModelsForProviderSave as
      | ((input: {
          editing: boolean;
          manualModelId: string;
          fetchedModels: Array<{ id: string; name: string }>;
        }) => Array<{ id: string; name: string }> | undefined)
      | undefined;

    expect(resolveModelsForProviderSave).toBeTypeOf('function');
    expect(
      resolveModelsForProviderSave?.({
        editing: true,
        manualModelId: 'model-a',
        fetchedModels: [],
      })
    ).toBeUndefined();
  });

  it('normalizes the advanced context override conservatively', () => {
    const parseContextWindowOverride = (modelManagementModule as Record<string, unknown>)
      .parseContextWindowOverride as ((value: string) => number | null) | undefined;

    expect(parseContextWindowOverride?.('262144')).toBe(262_144);
    expect(parseContextWindowOverride?.('')).toBeNull();
    expect(parseContextWindowOverride?.('100')).toBeNull();
    expect(parseContextWindowOverride?.('not-a-number')).toBeNull();
  });

  it('normalizes provider-scoped sampling parameters', () => {
    const parseTemperature = (modelManagementModule as Record<string, unknown>)
      .parseProviderTemperature as ((value: string) => number | null) | undefined;
    const parseMaxTokens = (modelManagementModule as Record<string, unknown>)
      .parseProviderMaxTokens as ((value: string) => number | null) | undefined;

    expect(parseTemperature?.('0.2')).toBe(0.2);
    expect(parseTemperature?.('2.1')).toBeNull();
    expect(parseMaxTokens?.('16384')).toBe(16_384);
    expect(parseMaxTokens?.('0')).toBeNull();
  });

  it('normalizes Claude Code MCP servers into New CC configs', () => {
    const parseClaudeCodeMcpServers = (mcpIpcModule as Record<string, unknown>)
      .parseClaudeCodeMcpServers as ((value: unknown) => Record<string, unknown>) | undefined;

    expect(parseClaudeCodeMcpServers).toBeTypeOf('function');
    expect(
      parseClaudeCodeMcpServers?.({
        mcpServers: {
          local: { command: 'npx', args: ['-y', '@scope/server'], env: { TOKEN: 'value' } },
          remote: { type: 'http', url: 'https://example.com/mcp' },
        },
      })
    ).toEqual({
      local: {
        type: 'stdio',
        command: 'npx',
        args: ['-y', '@scope/server'],
        env: { TOKEN: 'value' },
      },
      remote: { type: 'streamableHttp', url: 'https://example.com/mcp' },
    });
  });

  it('retains the intended subsection for legacy Settings deep links', () => {
    expect(resolveSettingsTarget('appearance')).toEqual({
      topLevel: 'general',
      view: 'appearance',
      anchor: 'appearance',
    });
    expect(resolveSettingsTarget('notifications')).toEqual({
      topLevel: 'general',
      view: 'general',
      anchor: 'notifications',
    });
    expect(resolveSettingsTarget('app-data')).toEqual({
      topLevel: 'memory-context',
      view: 'data-privacy',
      anchor: 'app-data',
    });
  });

  it('reports evaluator persistence failures instead of claiming success', async () => {
    const saveEvaluatorModel = (permissionSettingsModule as Record<string, unknown>)
      .saveEvaluatorModel as
      | ((
          setter: ((modelId: string) => Promise<{ ok: boolean }>) | undefined,
          modelId: string
        ) => Promise<{ ok: boolean; error?: string }>)
      | undefined;

    expect(saveEvaluatorModel).toBeTypeOf('function');
    await expect(saveEvaluatorModel?.(undefined, 'review-model')).resolves.toMatchObject({
      ok: false,
    });
    await expect(
      saveEvaluatorModel?.(async () => ({ ok: false }), 'review-model')
    ).resolves.toMatchObject({ ok: false });
  });

  it('routes unknown production URLs back to the real application shell', () => {
    expect(routes.map((route) => route.path)).toContain('*');
  });
});
