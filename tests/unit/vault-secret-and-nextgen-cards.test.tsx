import { botShellPromptWithContext } from '../../src/modules/bot-shell/hooks/useBotShellPromptContext';
import type { ComputerWindowState } from '../../electron/shared/computer-window';
import { BotShell } from '../../src/modules/bot-shell/components/BotShell';
import { takeoverVerifyReplies } from '../../src/modules/bot-shell/components/HumanTakeoverCard';
import { parseBotInteractiveCards } from '../../src/modules/bot-shell/model/botInteractiveCards';
import { resetBotRuntimePersistence } from '../../src/modules/bot-shell/model/botRuntimePersistence';
import type {
  BotHistoryMessage,
  BotHostEvent,
  BotLanguage,
} from '../../src/modules/bot-shell/model/types';

import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { getSecretProvider } from '../../src/shared/lib/secretProviderCatalog';
import { SudoPrivilegeCard } from '../../src/shared/ui/SudoPrivilegeCard';
import { SealedVaultReceipt, VaultSecretCard } from '../../src/shared/ui/VaultSecretCard';
import type { SecretVaultApi, SecretVaultEntrySummary } from '../../src/types/secret-vault';

const envVar = 'OPENAI_API_KEY';
const sample = 'sk-fixture-local-9a2f';
const profile = 'writer';
const projectPath = '/project/demo';
const entry: SecretVaultEntrySummary = {
  envVar,
  scope: 'global',
  maskedHint: '••••9a2f',
  trustedBots: [profile],
  projectPath: null,
  autoTrustAllBots: false,
  updatedAt: '2026-01-01T00:00:00Z',
};
const existingApi = Object.getOwnPropertyDescriptor(window, 'electronAPI');
const existingClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

function bridge(vault: Partial<SecretVaultApi> | undefined) {
  const openExternalUrl = vi.fn(async () => ({ ok: true }));
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { vault, openExternalUrl },
  });
  return openExternalUrl;
}
function mockVault(summary: SecretVaultEntrySummary | null = null, alreadyAuthorized = false) {
  const vault = {
    lookupSecret: vi
      .fn<SecretVaultApi['lookupSecret']>()
      .mockResolvedValue({ found: Boolean(summary), summary, alreadyAuthorized }),
    storeSecret: vi.fn<SecretVaultApi['storeSecret']>(async (args) => ({
      ...entry,
      scope: args.scope,
      projectPath: args.scope === 'project' ? args.projectPath : null,
    })),
    revokeSecret: vi.fn<SecretVaultApi['revokeSecret']>().mockResolvedValue(undefined),
    authorizeBot: vi.fn<SecretVaultApi['authorizeBot']>().mockResolvedValue(summary ?? entry),
  };
  bridge(vault);
  return vault;
}
function show(onRespond = vi.fn().mockResolvedValue(undefined), onSealed = vi.fn()) {
  const view = render(
    <VaultSecretCard {...{ envVar, profile, projectPath, onRespond, onSealed }} language="en" />
  );
  return { ...view, onRespond, onSealed };
}
function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}

afterEach(() => {
  cleanup();
  if (existingApi) Object.defineProperty(window, 'electronAPI', existingApi);
  else Reflect.deleteProperty(window, 'electronAPI');
  if (existingClipboard) Object.defineProperty(navigator, 'clipboard', existingClipboard);
  else Reflect.deleteProperty(navigator, 'clipboard');
});

describe('VaultSecretCard', () => {
  it('opens only the bundled provider dashboard and accepts a custom prefix', async () => {
    const vault = mockVault();
    const open = bridge(vault);
    const { onRespond } = show();
    const input = await screen.findByLabelText('Secret key');
    expect(input.getAttribute('type')).toBe('password');
    fireEvent.click(screen.getByRole('link', { name: 'Get a key' }));
    expect(open).toHaveBeenCalledWith('https://platform.openai.com/api-keys');
    expect(
      (screen.getByRole('radio', { name: 'Global keychain' }) as HTMLInputElement).checked
    ).toBe(true);
    fireEvent.change(input, { target: { value: 'custom-key' } });
    expect(screen.getByText(/Unusual prefix/)).toBeTruthy();
    click('Show key');
    expect(input.getAttribute('type')).toBe('text');
    click('Hide key');
    fireEvent.click(screen.getByRole('checkbox'));
    click('Save and authorize');
    await waitFor(() => expect(onRespond).toHaveBeenCalledWith({ vaultEnvVar: envVar }));
    expect(vault.storeSecret).toHaveBeenCalledWith({
      envVar,
      value: 'custom-key',
      scope: 'global',
      profile,
      projectPath,
      autoTrustAllBots: true,
    });
  });

  it('keeps plaintext out of retries and the receipt, including the response error message', async () => {
    const vault = mockVault();
    const reply = vi.fn().mockRejectedValueOnce(new Error(sample)).mockResolvedValueOnce(undefined);
    const { onSealed, container } = show(reply);
    fireEvent.change(await screen.findByLabelText('Secret key'), { target: { value: sample } });
    expect(screen.getByText('Prefix matches')).toBeTruthy();
    click('Save and authorize');
    await screen.findByRole('alert');
    expect(container.innerHTML).not.toContain(sample);
    expect(onSealed).not.toHaveBeenCalled();
    click('Retry submission');
    await waitFor(() => expect(onSealed).toHaveBeenCalledWith(entry));
    expect(vault.storeSecret).toHaveBeenCalledTimes(1);
    expect(reply.mock.calls).toEqual([[{ vaultEnvVar: envVar }], [{ vaultEnvVar: envVar }]]);
    expect(screen.getByText('••••9a2f')).toBeTruthy();
    expect(container.innerHTML).not.toContain(sample);
  });

  it('requires a click to reuse an individually trusted project key and revokes its exact scope', async () => {
    const vault = mockVault({ ...entry, scope: 'project', projectPath }, true);
    const { onRespond } = show();
    const authorize = await screen.findByRole('button', { name: 'Authorize this bot' });
    expect(vault.lookupSecret).toHaveBeenCalledWith({ envVar, profile, projectPath });
    expect(onRespond).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Secret key')).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    fireEvent.click(authorize);
    await screen.findByRole('button', { name: 'Revoke' });
    expect(vault.authorizeBot).toHaveBeenCalledWith({
      envVar,
      scope: 'project',
      projectPath,
      expectedUpdatedAt: entry.updatedAt,
      profile,
      autoTrustAllBots: false,
    });
    expect(vault.storeSecret).not.toHaveBeenCalled();
    expect(onRespond).toHaveBeenCalledWith({ vaultEnvVar: envVar });
    click('Revoke');
    await screen.findByText('Removed from the vault');
    expect(vault.revokeSecret).toHaveBeenCalledWith({
      envVar,
      scope: 'project',
      projectPath,
      expectedUpdatedAt: entry.updatedAt,
    });
  });

  it('can revoke a saved credential whose delivery failed, before declining the prompt', async () => {
    const vault = mockVault();
    const { onRespond } = show(
      vi.fn().mockRejectedValueOnce(new Error(sample)).mockResolvedValue(undefined)
    );
    fireEvent.change(await screen.findByLabelText('Secret key'), { target: { value: sample } });
    click('Save and authorize');
    await screen.findByRole('alert');
    click('Revoke saved key');
    await screen.findByLabelText('Secret key');
    click('Decline');
    await screen.findByText('Key request declined');
    expect(vault.revokeSecret).toHaveBeenCalledWith({
      envVar,
      scope: 'global',
      projectPath: null,
      expectedUpdatedAt: entry.updatedAt,
    });
    expect(onRespond.mock.calls).toEqual([[{ vaultEnvVar: envVar }], [false]]);
  });

  it('keeps the replacement within a scope that can actually resolve for this request', async () => {
    mockVault({ ...entry, scope: 'project', projectPath });
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Use a new key…' }));
    expect(
      (screen.getByRole('radio', { name: 'Global keychain' }) as HTMLInputElement).disabled
    ).toBe(true);
    expect((screen.getByRole('radio', { name: 'This project' }) as HTMLInputElement).checked).toBe(
      true
    );
    expect((screen.getByRole('radio', { name: 'This session' }) as HTMLInputElement).disabled).toBe(
      false
    );
  });

  it('offers a new masked key instead of reusing the existing entry, with a memory-only scope', async () => {
    const vault = mockVault(entry);
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Use a new key…' }));
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('radio', { name: 'This session' }));
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByText(/Held in memory/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Secret key'), { target: { value: sample } });
    click('Save and authorize');
    await screen.findByText('Held in session memory');
    expect(vault.storeSecret).toHaveBeenCalledWith({
      envVar,
      value: sample,
      scope: 'session',
      profile,
      projectPath,
      autoTrustAllBots: false,
    });
    expect(vault.authorizeBot).not.toHaveBeenCalled();
    expect(screen.queryByText(/system keychain/)).toBeNull();
  });

  it('silently sends a previously trusted wildcard exactly once in StrictMode', async () => {
    const vault = mockVault({ ...entry, autoTrustAllBots: true, trustedBots: ['*'] }, true);
    const onRespond = vi.fn().mockResolvedValue(undefined);
    render(
      <StrictMode>
        <VaultSecretCard {...{ envVar, profile, projectPath, onRespond }} language="zh-CN" />
      </StrictMode>
    );
    await screen.findByRole('button', { name: '撤销' });
    expect(onRespond.mock.calls).toEqual([[{ vaultEnvVar: envVar }]]);
    expect(vault.authorizeBot).not.toHaveBeenCalled();
    expect(vault.storeSecret).not.toHaveBeenCalled();
    expect(screen.getByText('已由系统钥匙串加密托管')).toBeTruthy();
  });

  it('fails closed after a storage failure and retries the encrypted write', async () => {
    const vault = mockVault();
    vault.storeSecret.mockRejectedValueOnce(new Error(sample));
    const { onRespond, onSealed, container } = show();
    fireEvent.change(await screen.findByLabelText('Secret key'), { target: { value: sample } });
    expect(container.innerHTML).not.toContain(sample);
    click('Save and authorize');
    await screen.findByRole('alert');
    expect(onRespond).not.toHaveBeenCalled();
    expect(onSealed).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /Send directly/ })).toBeNull();
    click('Save and authorize');
    await screen.findByRole('button', { name: 'Revoke' });
    expect(vault.storeSecret).toHaveBeenCalledTimes(2);
    expect(onRespond.mock.calls).toEqual([[{ vaultEnvVar: envVar }]]);
  });

  it('can retry a failed lookup without exposing a direct-send path', async () => {
    const vault = mockVault();
    vault.lookupSecret.mockRejectedValueOnce(new Error(sample));
    show();
    await screen.findByRole('alert');
    expect(screen.queryByLabelText('Secret key')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send directly' })).toBeNull();
    click('Check the vault again');
    await screen.findByLabelText('Secret key');
    expect(vault.lookupSecret).toHaveBeenCalledTimes(2);
  });

  it.each([
    { name: envVar, supported: false, text: /Update the desktop runtime/ },
    { name: 'invalid key', supported: true, text: /invalid environment variable/ },
  ])(
    'keeps a vault-enabled but incompatible request decline-only ($name)',
    async ({ name, supported, text }) => {
      const vault = mockVault();
      const onRespond = vi.fn().mockResolvedValue(undefined);
      render(
        <VaultSecretCard
          envVar={name}
          vaultSupported={supported}
          language="en"
          onRespond={onRespond}
        />
      );
      expect((await screen.findByRole('alert')).textContent).toMatch(text);
      expect(screen.queryByLabelText('Secret key')).toBeNull();
      expect(vault.lookupSecret).not.toHaveBeenCalled();
      click('Decline');
      await screen.findByText('Key request declined');
      expect(onRespond.mock.calls).toEqual([[false]]);
    }
  );

  it('submits directly with an explicit disclosure when the legacy bridge has no vault', async () => {
    bridge(undefined);
    const { onRespond, onSealed } = show();
    expect(await screen.findByText(/Oria vault will not save/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Secret key'), { target: { value: sample } });
    click('Send directly');
    await screen.findByText('Key sent to the current request');
    expect(onRespond.mock.calls).toEqual([[sample]]);
    expect(onSealed).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Revoke' })).toBeNull();
  });

  it('allows declining without the vault or a provider match, and discards input on request change', async () => {
    bridge(undefined);
    const onRespond = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(<VaultSecretCard {...{ envVar, language: 'zh', onRespond }} />);
    const field = await screen.findByLabelText('密钥');
    fireEvent.change(field, { target: { value: sample } });
    rerender(<VaultSecretCard envVar="constructor" language="zh" onRespond={onRespond} />);
    expect(screen.queryByRole('link')).toBeNull();
    expect(((await screen.findByLabelText('密钥')) as HTMLInputElement).value).toBe('');
    click('拒绝');
    await screen.findByText('已拒绝提供密钥');
    expect(onRespond).toHaveBeenCalledWith(false);
  });

  it.each([true, false])(
    'pastes a masked key and reports clipboard clearing correctly (clear=%s)',
    async (clears) => {
      mockVault();
      const writeText = vi.fn();
      if (clears) writeText.mockResolvedValue(undefined);
      else writeText.mockRejectedValue(new Error('permission'));
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { readText: vi.fn(async () => sample), writeText },
      });
      show();
      await screen.findByLabelText('Secret key');
      click('Show key');
      click('Paste and clear clipboard');
      await waitFor(() =>
        expect((screen.getByLabelText('Secret key') as HTMLInputElement).value).toBe(sample)
      );
      expect(writeText).toHaveBeenCalledWith('');
      expect(screen.getByLabelText('Secret key').getAttribute('type')).toBe('password');
      if (!clears)
        expect(screen.getByRole('alert').textContent).toContain('clear your clipboard manually');
    }
  );

  it('cannot revoke a replacement through an old receipt', async () => {
    const vault = mockVault();
    vault.revokeSecret.mockRejectedValue(
      new Error('Vault entry has changed. Refresh before continuing.')
    );
    const onRevoked = vi.fn();
    render(<SealedVaultReceipt summary={entry} language="en" onRevoked={onRevoked} />);
    click('Revoke');
    await screen.findByText('The key has changed. Use the latest receipt.');
    expect(onRevoked).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Revoke' })).toBeNull();
    expect(vault.revokeSecret).toHaveBeenCalledWith({
      envVar,
      scope: 'global',
      projectPath: null,
      expectedUpdatedAt: entry.updatedAt,
    });
  });

  it('retains the receipt after a failed revocation and allows a retry', async () => {
    const vault = mockVault();
    vault.revokeSecret.mockRejectedValueOnce(new Error(sample));
    const onRevoked = vi.fn();
    render(<SealedVaultReceipt summary={entry} language="en" onRevoked={onRevoked} />);
    click('Revoke');
    await screen.findByRole('alert');
    expect(onRevoked).not.toHaveBeenCalled();
    click('Revoke');
    await waitFor(() => expect(onRevoked).toHaveBeenCalledOnce());
  });

  it('ignores a late wildcard lookup for a previous request', async () => {
    const vault = mockVault();
    let resolve!: (value: Awaited<ReturnType<SecretVaultApi['lookupSecret']>>) => void;
    vault.lookupSecret.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        })
    );
    const { rerender, onRespond } = show();
    rerender(<VaultSecretCard envVar="OTHER_KEY" language="en" onRespond={onRespond} />);
    await screen.findByLabelText('Secret key');
    await act(async () => {
      resolve({
        summary: { ...entry, trustedBots: ['*'], autoTrustAllBots: true },
        alreadyAuthorized: true,
        found: true,
      });
    });
    expect(onRespond).not.toHaveBeenCalled();
    expect(screen.queryByText(envVar)).toBeNull();
  });
});

describe('secret provider catalog', () => {
  it('resolves real credential variables to bundled HTTPS destinations, with no input-controlled URL', () => {
    for (const key of [
      'OPENAI_API_KEY',
      'ANTHROPIC_API_KEY',
      'GITHUB_TOKEN',
      'STRIPE_SECRET_KEY',
      'BRAVE_API_KEY',
      'TAVILY_API_KEY',
      'NOTION_API_KEY',
      'FIRECRAWL_API_KEY',
      'ELEVENLABS_API_KEY',
      'CLOUDFLARE_API_TOKEN',
      'SUPABASE_SERVICE_ROLE_KEY',
      'TELEGRAM_BOT_TOKEN',
      'SLACK_BOT_TOKEN',
      'FEISHU_APP_SECRET',
      'GEMINI_API_KEY',
      'OPENROUTER_API_KEY',
      'GROQ_API_KEY',
      'DEEPSEEK_API_KEY',
      'MISTRAL_API_KEY',
      'HF_TOKEN',
      'LINEAR_API_KEY',
      'AIRTABLE_API_KEY',
    ]) {
      const provider = getSecretProvider(key);
      expect(provider?.name).toBeTruthy();
      expect(new URL(provider!.dashboard).protocol).toBe('https:');
    }
    for (const unknown of [
      'https://example.test',
      'OPENAI_API_KEY=https://example.test',
      '__proto__',
    ]) {
      expect(getSecretProvider(unknown)).toBeUndefined();
    }
  });
});

describe('SudoPrivilegeCard', () => {
  it('shows the entire command, accepts an ephemeral password and clears it before awaiting the reply', async () => {
    const vault = mockVault();
    let finish!: () => void;
    const onRespond = vi.fn(
      () =>
        new Promise<void>((done) => {
          finish = done;
        })
    );
    const { container } = render(
      <SudoPrivilegeCard
        command={'install sample /opt/demo\nls /opt/demo'}
        language="zh"
        onRespond={onRespond}
      />
    );
    expect(screen.getByLabelText('命令').textContent).toBe(
      'install sample /opt/demo\nls /opt/demo'
    );
    const field = screen.getByLabelText('管理员密码') as HTMLInputElement;
    expect(field.type).toBe('password');
    fireEvent.change(field, { target: { value: sample } });
    click('授权执行');
    expect(onRespond).toHaveBeenCalledWith(sample);
    expect(field.value).toBe('');
    expect(container.innerHTML).not.toContain(sample);
    expect(vault.storeSecret).not.toHaveBeenCalled();
    await act(async () => {
      finish();
    });
    expect(screen.getByText('已授权执行')).toBeTruthy();
  });

  it('sends false on refusal, keeping failed response details out of the UI', async () => {
    const onRespond = vi.fn().mockRejectedValueOnce(new Error(sample)).mockResolvedValue(undefined);
    const { container } = render(
      <SudoPrivilegeCard command="install demo" language="en" onRespond={onRespond} />
    );
    fireEvent.change(screen.getByLabelText('Administrator password'), {
      target: { value: sample },
    });
    click('Decline');
    await screen.findByRole('alert');
    expect(container.innerHTML).not.toContain(sample);
    click('Decline');
    await screen.findByText('Execution declined');
    expect(onRespond.mock.calls).toEqual([[false], [false]]);
  });
});

// Keep this suite local: Batch C may not edit the shared legacy cases.
// The current submit boundary includes a deduplication submissionId.
const sessionId = 'studio-session';
const workspace = '/work/studio';
const summary: SecretVaultEntrySummary = {
  envVar: 'OPENAI_API_KEY',
  scope: 'project',
  projectPath: workspace,
  trustedBots: ['studio'],
  autoTrustAllBots: false,
  maskedHint: '••••9a2f',
  updatedAt: '2026-01-10T00:00:00Z',
};

function desktop(history: BotHistoryMessage[] = [], language: BotLanguage = 'en') {
  const listeners = new Set<(event: BotHostEvent) => void>();
  const respond = vi.fn(async () => {});
  const submitPrompt = vi.fn(async () => ({ accepted: true }));
  const lookupSecret = vi.fn(async () => ({ found: true, alreadyAuthorized: false, summary }));
  const authorizeBot = vi.fn(async () => summary);
  const revokeSecret = vi.fn(async () => {});
  const computerWindowListeners = new Set<(state: ComputerWindowState) => void>();
  const computerWindowOpen = vi.fn(async () => ({ open: true, takeover: true }));
  const resolvePreviewTarget = vi.fn(async () => ({
    kind: 'file',
    previewKind: 'text',
    content: 'export const updated = true;',
  }));
  const profile = { profile: 'studio', name: 'Studio', isDefault: false, description: '' };
  const session = {
    sessionId,
    storedSessionId: sessionId,
    profile: 'studio',
    title: 'Studio',
    updatedAt: '2026-01-10',
    parentSessionId: null,
    source: 'desktop',
    archived: false,
    workspaceKind: 'projectless',
    projectId: null,
    cwd: workspace,
  };
  const api = {
    oriaCore: {
      getStatus: async () => ({ state: 'ready' }),
      onStatus: () => () => {},
      listProfiles: async () => ['studio'],
      getProfileCatalog: async () => ({ profiles: [profile], activeProfile: null }),
      listSessions: async () => [session],
      getHistory: async () => [
        { role: 'assistant' as const, content: 'Ready in Studio', rowId: 1 },
        ...history,
      ],
      activateSession: async () => {},
      respond,
      submitPrompt,
      resolvePreviewTarget,
      onEvent: (fn: (event: BotHostEvent) => void) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    },
    vault: { lookupSecret, authorizeBot, revokeSecret },
    sandbox: {
      computerWindowOpen,
      onComputerWindowState: (listener: (state: ComputerWindowState) => void) => {
        computerWindowListeners.add(listener);
        return () => computerWindowListeners.delete(listener);
      },
    },
  };
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: api });
  const mount = () => render(<BotShell language={language} onSwitchToWorkbench={vi.fn()} />);
  function emit(type: string, payload: unknown) {
    act(() =>
      listeners.forEach((callback) =>
        callback({ type, session_id: sessionId, receivedAt: Date.now(), ownerId: 1, payload })
      )
    );
  }
  return {
    mount,
    emit,
    respond,
    submitPrompt,
    lookupSecret,
    authorizeBot,
    revokeSecret,
    computerWindowOpen,
    emitComputerWindowState: (state: ComputerWindowState) =>
      act(() => computerWindowListeners.forEach((listener) => listener(state))),
    resolvePreviewTarget,
  };
}

function registerBotNextgenCardTests() {
  describe('Bot prompt and message card integration', () => {
    afterEach(() => {
      cleanup();
      resetBotRuntimePersistence();
    });

    it('answers and skips real free-text requests without leaving the owning conversation', async () => {
      const app = desktop();
      app.mount();
      await screen.findByText('Ready in Studio');
      app.emit('clarify.request', { request_id: 'ask', question: 'Where do we publish?' });
      const card = within(screen.getByRole('region', { name: 'Clarification needed' }));
      expect(card.queryByRole('button', { name: /Workbench/ })).toBeNull();
      fireEvent.change(card.getByRole('textbox', { name: 'Your answer' }), {
        target: { value: 'Studio' },
      });
      fireEvent.click(card.getByRole('button', { name: 'Confirm answer' }));
      await waitFor(() =>
        expect(app.respond).toHaveBeenCalledWith({
          kind: 'clarify',
          sessionId,
          requestId: 'ask',
          answer: 'Studio',
        })
      );
      app.emit('clarify.request', { request_id: 'skip', question: 'Any other details?' });
      fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
      await waitFor(() =>
        expect(app.respond).toHaveBeenCalledWith({
          kind: 'clarify',
          sessionId,
          requestId: 'skip',
          answer: '',
        })
      );
      expect(app.submitPrompt).not.toHaveBeenCalled();
    });

    it('authorizes the owning Bot with a reference and keeps a revocable masked receipt on remount', async () => {
      const app = desktop();
      const view = app.mount();
      await screen.findByText('Ready in Studio');
      app.emit('secret.request', {
        request_id: 'credential',
        env_var: summary.envVar,
        vaultSupported: true,
      });
      fireEvent.click(await screen.findByRole('button', { name: 'Authorize this bot' }));
      expect(app.lookupSecret).toHaveBeenCalledWith({
        envVar: summary.envVar,
        projectPath: workspace,
        profile: 'studio',
      });
      await waitFor(() =>
        expect(app.respond).toHaveBeenCalledWith({
          kind: 'secret',
          vaultEnvVar: summary.envVar,
          sessionId,
          requestId: 'credential',
        })
      );
      await screen.findByRole('button', { name: 'Revoke' });
      expect(document.querySelector('[data-vault-secret-card]')).toBeNull();
      view.unmount();
      app.mount();
      const receipt = await screen.findByText('••••9a2f');
      expect(receipt.closest('[data-vault-receipt]')).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Revoke' }));
      await waitFor(() =>
        expect(app.revokeSecret).toHaveBeenCalledWith(
          expect.objectContaining({ envVar: summary.envVar, projectPath: workspace })
        )
      );
      await waitFor(() => expect(screen.queryByText('••••9a2f')).toBeNull());
    });

    it('offers refusal on a runtime that cannot accept a vault grant', async () => {
      const app = desktop();
      app.mount();
      await screen.findByText('Ready in Studio');
      app.emit('secret.request', {
        request_id: 'legacy',
        env_var: 'SERVICE_KEY',
        vaultSupported: false,
      });
      expect(await screen.findByText('Update the desktop runtime to use the vault.')).toBeTruthy();
      expect(app.lookupSecret).not.toHaveBeenCalled();
      expect(screen.queryByLabelText('Secret key')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
      await waitFor(() =>
        expect(app.respond).toHaveBeenCalledWith({
          kind: 'secret',
          sessionId,
          requestId: 'legacy',
          value: null,
        })
      );
    });

    it('submits a direct secret or refusal on a bridge without vault storage', async () => {
      const app = desktop();
      Reflect.deleteProperty(window.electronAPI, 'vault');
      app.mount();
      await screen.findByText('Ready in Studio');
      app.emit('secret.request', { request_id: 'direct', env_var: 'SERVICE_KEY' });
      const field = (await screen.findByLabelText('Secret key')) as HTMLInputElement;
      expect(field.type).toBe('password');
      fireEvent.change(field, { target: { value: 'ephemeral-example' } });
      fireEvent.click(screen.getByRole('button', { name: 'Send directly' }));
      await waitFor(() =>
        expect(app.respond).toHaveBeenCalledWith({
          kind: 'secret',
          sessionId,
          requestId: 'direct',
          value: 'ephemeral-example',
        })
      );
      app.emit('secret.request', { request_id: 'refuse', env_var: 'SERVICE_KEY' });
      fireEvent.click(await screen.findByRole('button', { name: 'Decline' }));
      await waitFor(() =>
        expect(app.respond).toHaveBeenCalledWith({
          kind: 'secret',
          sessionId,
          requestId: 'refuse',
          value: null,
        })
      );
      expect(document.querySelector('[data-vault-receipt]')).toBeNull();
      expect(app.submitPrompt).not.toHaveBeenCalled();
    });

    it('routes a masked administrator password or refusal only to the pending request', async () => {
      const app = desktop();
      app.mount();
      await screen.findByText('Ready in Studio');
      app.emit('sudo.request', { request_id: 'elevated', command: 'sudo -v' });
      const field = screen.getByLabelText('Administrator password') as HTMLInputElement;
      expect(field.type).toBe('password');
      fireEvent.change(field, { target: { value: 'ephemeral-example' } });
      fireEvent.click(screen.getByRole('button', { name: 'Authorize execution' }));
      await waitFor(() =>
        expect(app.respond).toHaveBeenCalledWith({
          kind: 'sudo',
          password: 'ephemeral-example',
          sessionId,
          requestId: 'elevated',
        })
      );
      app.emit('sudo.request', { request_id: 'declined', command: 'sudo -v' });
      fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
      await waitFor(() =>
        expect(app.respond).toHaveBeenCalledWith({
          kind: 'sudo',
          password: null,
          sessionId,
          requestId: 'declined',
        })
      );
      expect(app.submitPrompt).not.toHaveBeenCalled();
    });

    it('turns an explicit request into a takeover window and automatically verifies after close', async () => {
      const fence = [
        '```newcc-takeover-request',
        JSON.stringify({ status: 'waiting', reason: '请在网页中确认登录。' }),
        '```',
      ].join('\n');
      const app = desktop(
        [{ role: 'assistant', rowId: 2, content: `正在等待。\n\n${fence}\n\n完成后请告诉我。` }],
        'zh'
      );
      app.mount();
      const open = await screen.findByRole('button', { name: '前往授权' });
      expect(screen.getByText('请在网页中确认登录。')).toBeTruthy();
      expect(screen.getByText('完成后请告诉我。')).toBeTruthy();
      expect(screen.queryByText(/newcc-takeover-request/)).toBeNull();
      fireEvent.click(open);
      await waitFor(() =>
        expect(app.computerWindowOpen).toHaveBeenCalledWith(
          expect.objectContaining({ takeover: true })
        )
      );
      expect(app.submitPrompt).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: '已手动完成？直接继续' })).toBeNull();
      app.emitComputerWindowState({ open: true });
      app.emitComputerWindowState({ open: false, hadTakeover: true, connected: true });
      await waitFor(() =>
        expect(app.submitPrompt).toHaveBeenCalledWith({
          sessionId,
          submissionId: expect.any(String),
          text: botShellPromptWithContext(takeoverVerifyReplies.zh, 'studio', true, [], 'zh'),
        })
      );
      expect(await screen.findByText('已交回核验并继续执行')).toBeTruthy();
      const example = `\`\`\`\`markdown\n${fence}\n\`\`\`\``;
      expect(parseBotInteractiveCards(example)).toEqual([{ type: 'text', text: example }]);
    });

    it('restores a verification receipt and keeps a follow-up paused request actionable', async () => {
      const request = (status: string) =>
        '```newcc-takeover-request\n' + JSON.stringify({ status }) + '\n```';
      const app = desktop([
        { role: 'assistant', rowId: 2, content: request('waiting') },
        { role: 'user', rowId: 3, content: takeoverVerifyReplies.en },
        { role: 'assistant', rowId: 4, content: request('incomplete') },
      ]);
      app.mount();
      expect(await screen.findByText('Resumed')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Authorize again' })).toBeTruthy();
      expect(app.computerWindowOpen).not.toHaveBeenCalled();
      expect(app.submitPrompt).not.toHaveBeenCalled();
    });

    it('opens the actual changed source file from successful durable tool evidence in a session-scoped stage', async () => {
      const app = desktop([
        {
          role: 'assistant',
          rowId: 2,
          content: '',
          tool_calls: [
            {
              id: 'patch-tool',
              function: { name: 'patch', arguments: JSON.stringify({ path: 'src/view.ts' }) },
            },
          ],
        },
        {
          role: 'tool',
          rowId: 3,
          content: '',
          tool_call_id: 'patch-tool',
          toolName: 'patch',
          toolResult: {
            files_modified: [workspace + '/src/view.ts'],
            diff: '--- a/src/view.ts\n+++ b/src/view.ts\n@@ -1 +1 @@\n-old\n+new',
          },
        },
        {
          role: 'tool',
          rowId: 4,
          content: '',
          toolName: 'read_file',
          toolArgs: { path: 'private.ts' },
        },
        {
          role: 'tool',
          rowId: 5,
          content: '',
          toolName: 'write_file',
          toolStatus: 'error',
          toolArgs: { path: 'failed.ts' },
        },
        { role: 'assistant', rowId: 6, content: 'The view is ready.' },
      ]);
      app.mount();
      const summary = await screen.findByRole('button', { name: 'Updated 1 file' });
      expect(summary.getAttribute('aria-expanded')).toBe('false');
      fireEvent.click(summary);
      const card = within(screen.getByRole('region', { name: 'Updated 1 file' }));
      expect(card.getByText('+1')).toBeTruthy();
      expect(card.queryByText('private.ts')).toBeNull();
      expect(card.queryByText('failed.ts')).toBeNull();
      expect(
        summary.closest('[data-bot-turn-tail]')?.previousElementSibling?.textContent
      ).toContain('The view is ready.');
      fireEvent.click(card.getByRole('button', { name: /src\/view\.ts/ }));
      expect(await screen.findByRole('region', { name: 'view.ts' })).toBeTruthy();
      expect(await screen.findByText('export const updated = true;')).toBeTruthy();
      expect(app.resolvePreviewTarget).toHaveBeenCalledWith({
        sessionId,
        target: workspace + '/src/view.ts',
      });
    });

    it('shows successful streamed writes once the turn settles without enabling process details', async () => {
      const history: BotHistoryMessage[] = [];
      const app = desktop(history);
      app.mount();
      await screen.findByText('Ready in Studio');
      app.emit('tool.start', {
        tool_id: 'write',
        name: 'write_file',
        args: { path: 'script.ts', content: 'private body' },
      });
      expect(screen.queryByRole('button', { name: 'Updated 1 file' })).toBeNull();
      app.emit('tool.complete', { tool_id: 'write', name: 'write_file', summary: 'Written' });
      expect(screen.queryByRole('button', { name: 'Updated 1 file' })).toBeNull();
      // A terminal event refreshes durable history. Return the write the gateway just committed.
      history.push(
        {
          role: 'tool',
          rowId: 2,
          content: '',
          toolName: 'write_file',
          toolArgs: { path: 'script.ts', content: 'private body' },
        },
        { role: 'assistant', rowId: 3, content: 'The script is ready.' }
      );
      await act(async () => app.emit('message.complete', { text: 'The script is ready.' }));
      const summary = await screen.findByRole('button', { name: 'Updated 1 file' });
      expect(summary.closest('[data-bot-turn-tail]')).toBeTruthy();
      fireEvent.click(summary);
      const changes = within(screen.getByRole('region', { name: 'Updated 1 file' }));
      expect(changes.getByRole('button', { name: /^script\.ts(?:\s+\+1)?$/ })).toHaveProperty(
        'title',
        workspace + '/script.ts'
      );
      expect(screen.queryByText('private body')).toBeNull();
    });
  });
}

registerBotNextgenCardTests();
