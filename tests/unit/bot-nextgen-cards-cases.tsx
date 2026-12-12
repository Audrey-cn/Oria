import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
import type { SecretVaultEntrySummary } from '../../src/types/secret-vault';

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

export function registerBotNextgenCardTests() {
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
          text: expect.stringContaining('我已关闭电脑授权窗口，请核验当前登录/确认状态'),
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

    it('keeps successful streaming writes visible without enabling process details', async () => {
      const app = desktop();
      app.mount();
      await screen.findByText('Ready in Studio');
      app.emit('tool.start', {
        tool_id: 'write',
        name: 'write_file',
        args: { path: 'script.ts', content: 'private body' },
      });
      expect(screen.queryByRole('button', { name: 'Updated 1 file' })).toBeNull();
      app.emit('tool.complete', { tool_id: 'write', name: 'write_file', summary: 'Written' });
      const summary = await screen.findByRole('button', { name: 'Updated 1 file' });
      expect(summary.closest('[data-bot-turn-tail]')).toBeTruthy();
      fireEvent.click(summary);
      expect(screen.getByRole('button', { name: 'script.ts' })).toBeTruthy();
      expect(screen.queryByText('private body')).toBeNull();
    });
  });
}
