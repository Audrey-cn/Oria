import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BotMaterialHandoff } from '../../src/modules/bot-shell/components/BotMaterialHandoff';
import { botShellPromptWithContext } from '../../src/modules/bot-shell/hooks/useBotShellPromptContext';
import type { BotProfile } from '../../src/modules/bot-shell/model/types';
import { writeBotBackendConfig } from '../../src/shared/lib/botBackendStorage';
import {
  BOT_CAPABILITY_TOTAL_LIMIT,
  buildBotCapabilityManifest,
  detectReferencedConnectors,
  formatBotCapability,
  missingConnectorIds,
  type BotCapabilityInput,
} from '../../src/shared/lib/botCapabilityManifest';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const core = (slug: string, extra: Partial<BotCapabilityInput> = {}): BotCapabilityInput => ({
  slug,
  engine: 'oriaCore',
  ...extra,
});

describe('bot capability manifest', () => {
  it('summarizes engine, model, connector ids, device alias and workspace', () => {
    const line = formatBotCapability(
      core('ops', {
        model: 'gpt-5',
        connectors: [
          { id: 'gmail', enabled: true },
          { id: 'github', enabled: false },
        ],
        sshAlias: 'mac-mini',
        hasWorkspace: true,
      })
    );
    expect(line).toBe(
      'Oria Core; model gpt-5; connectors: gmail,github(off); terminal on mac-mini; workspace: yes'
    );
  });

  it('does not claim "none" when connector data is unreadable', () => {
    expect(formatBotCapability(core('ops'))).toBe('Oria Core');
    expect(formatBotCapability(core('ops', { connectors: [] }))).toBe(
      'Oria Core; connectors: none'
    );
  });

  it('marks CLI Bots with what they cannot do', () => {
    const line = formatBotCapability({ slug: 'cx', engine: 'codex-cli' });
    expect(line).toMatch(/CLI/);
    expect(line).toMatch(/no connectors/);
    expect(line).toMatch(/cannot receive message_agent or forwards/);
  });

  it('stays within the total budget for ten Bots and degrades gracefully', () => {
    const inputs = Array.from({ length: 10 }, (_, i) =>
      core(`bot-${i}`, {
        model: 'a-very-long-model-label-that-keeps-going-and-going',
        connectors: Array.from({ length: 12 }, (_, c) => ({
          id: `connector-${c}-xxxxxxxx`,
          enabled: true,
        })),
        sshAlias: 'device-alias-long',
        hasWorkspace: true,
      })
    );
    const manifest = buildBotCapabilityManifest(inputs);
    expect(Object.keys(manifest)).toHaveLength(10);
    const total = Object.values(manifest).reduce((sum, line) => sum + line.length, 0);
    expect(total).toBeLessThanOrEqual(BOT_CAPABILITY_TOTAL_LIMIT);
    expect(Object.values(manifest).every((line) => line.length > 0)).toBe(true);
  });

  it('never includes host, user or port values', () => {
    const line = formatBotCapability(
      core('ops', { sshAlias: 'mac-mini', connectors: [{ id: 'gmail', enabled: true }] })
    );
    expect(line).not.toMatch(/\d+\.\d+\.\d+\.\d+|root|@/);
  });

  it('detects referenced connectors and computes the missing ones', () => {
    expect(
      detectReferencedConnectors(['called mcp_gmail_search', 'then Google Drive upload'])
    ).toEqual(['gmail', 'google-drive']);
    expect(missingConnectorIds(['gmail', 'github'], [{ id: 'GitHub', enabled: true }])).toEqual([
      'gmail',
    ]);
    expect(missingConnectorIds(['gmail'], [{ id: 'gmail', enabled: false }])).toEqual(['gmail']);
    expect(missingConnectorIds(['gmail'], undefined)).toEqual([]);
  });
});

describe('Chief delegation context roster', () => {
  const profiles: BotProfile[] = [
    { profile: null, name: 'Chief' },
    { profile: 'ops', name: 'Ops', description: 'Runs things' },
    { profile: 'cx', name: 'Codex Buddy' },
  ];

  function roster(capabilities?: Record<string, string>) {
    writeBotBackendConfig('cx', { engine: 'codex-cli' });
    const wire = botShellPromptWithContext(
      'hello',
      null,
      true,
      profiles,
      'en',
      undefined,
      capabilities
    );
    const raw = wire.slice(
      wire.indexOf('<oria-bot-delegation-context>') + 29,
      wire.indexOf('</oria-bot')
    );
    return JSON.parse(raw) as {
      bots: Array<{ slug: string; engine?: string; capabilities?: string }>;
      guidance: string[];
    };
  }

  it('includes CLI Bots marked as cli and attaches capability summaries', () => {
    const context = roster({
      ops: 'Oria Core; connectors: gmail',
      cx: 'OpenAI CLI (CLI); no connectors',
    });
    expect(context.bots.find((bot) => bot.slug === 'ops')).toMatchObject({
      capabilities: 'Oria Core; connectors: gmail',
    });
    expect(context.bots.find((bot) => bot.slug === 'ops')?.engine).toBeUndefined();
    expect(context.bots.find((bot) => bot.slug === 'cx')).toMatchObject({ engine: 'cli' });
    expect(context.guidance.some((line) => line.includes('engine "cli"'))).toBe(true);
  });

  it('still works when summaries are missing', () => {
    const context = roster(undefined);
    expect(context.bots.map((bot) => bot.slug).sort()).toEqual(['cx', 'ops']);
    expect(context.bots.every((bot) => bot.capabilities === undefined)).toBe(true);
  });
});

describe('pre-handoff connector notice', () => {
  const source = {
    kind: 'bot' as const,
    entityId: 'chief',
    conversationId: 'c',
    messageId: 'm',
    title: 'Chief',
    originalText: 'Drafted the reply via mcp_gmail_send and attached the file.',
  };
  const targets = [
    { kind: 'bot' as const, id: 'profile:ops', name: 'Ops', profile: 'ops', available: true },
  ];

  it('warns, offers connect or send anyway, and stays non-blocking', async () => {
    const deliver = vi.fn(async () => true);
    const opened = vi.fn();
    window.addEventListener('oria:open-settings', opened);
    render(
      <BotMaterialHandoff
        source={source}
        targets={targets}
        language="zh"
        onDeliver={deliver}
        loadTargetConnectors={async () => [{ id: 'github', enabled: true }]}
        onClose={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('option', { name: /Ops/ }));
    await screen.findByText('目标伙伴未连接 Gmail');
    fireEvent.click(screen.getByRole('button', { name: '去连接' }));
    expect(opened).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '仍然发送' }));
    await waitFor(() => expect(deliver).toHaveBeenCalledTimes(1));
    window.removeEventListener('oria:open-settings', opened);
  });

  it('shows nothing when the target has the connector or its status is unknown', async () => {
    const { rerender } = render(
      <BotMaterialHandoff
        source={source}
        targets={targets}
        language="en"
        onDeliver={vi.fn()}
        loadTargetConnectors={async () => [{ id: 'gmail', enabled: true }]}
        onClose={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('option', { name: /Ops/ }));
    await Promise.resolve();
    expect(screen.queryByText(/isn’t connected/)).toBeNull();
    rerender(
      <BotMaterialHandoff
        source={source}
        targets={targets}
        language="en"
        onDeliver={vi.fn()}
        loadTargetConnectors={async () => undefined}
        onClose={vi.fn()}
      />
    );
    await Promise.resolve();
    expect(screen.queryByText(/isn’t connected/)).toBeNull();
  });
});

describe('capability warm-up', () => {
  it('returns stale/engine-only data within the wait budget instead of blocking a send', async () => {
    const { readBotCapabilityManifestFast, invalidateBotCapabilityCache } =
      await import('../../src/modules/bot-shell/model/botCapabilityLoader');
    invalidateBotCapabilityCache();
    const never = new Promise(() => undefined);
    (window as unknown as { electronAPI: unknown }).electronAPI = {
      oriaCoreRuntime: { describeProfile: () => never, getWorkspaceConfig: () => never },
    };
    const started = Date.now();
    const manifest = await readBotCapabilityManifestFast(['ops'], 50);
    expect(Date.now() - started).toBeLessThan(500);
    expect(manifest.ops).toBe('Oria Core');
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  });
});
