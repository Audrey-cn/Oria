import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  OriaCoreChannelsSettingsSection,
  type OriaCoreMessagingCatalog,
  type OriaCoreMessagingUpdateInput,
} from '../../src/features/oria-channels';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((accept, decline) => {
    resolve = accept;
    reject = decline;
  });
  return { promise, resolve, reject };
}

function createApi() {
  let ready = false;
  const api = {
    listMessagingPlatforms: vi.fn(
      async ({ profile }: { profile: string | null }) =>
        ({
          profile,
          pendingPairingCount: 0,
          platforms: [
            {
              id: 'feishu',
              name: 'Feishu / Lark',
              enabled: false,
              configured: false,
              state: null,
              gatewayRunning: false,
              errorMessage: null,
              restartGeneration: null,
              dependencies: {
                ready,
                missingPackages: ready ? [] : ['lark-oapi'],
                extraName: 'feishu',
              },
              fields: [
                {
                  key: 'FEISHU_APP_ID',
                  label: 'App ID',
                  description: 'Application ID',
                  required: true,
                  advanced: false,
                  isSet: false,
                },
                {
                  key: 'FEISHU_APP_SECRET',
                  label: 'App Secret',
                  description: 'Application secret',
                  required: true,
                  advanced: false,
                  isSet: false,
                },
              ],
            },
          ],
        }) satisfies OriaCoreMessagingCatalog
    ),
    listMessagingPairings: vi.fn(async ({ profile }: { profile: string | null }) => ({
      profile,
      pending: [],
      approved: [],
    })),
    updateMessagingPlatform: vi.fn(async (input: OriaCoreMessagingUpdateInput) => {
      ready = true;
      return {
        ok: true as const,
        profile: input.profile,
        platformId: input.platformId,
        generation: 'generation-1',
      };
    }),
    restartMessagingPlatform: vi.fn(),
    testMessagingPlatform: vi.fn(),
  };
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: { oriaCore: api } });
  return api;
}

afterEach(cleanup);

describe('channel SDK installation', () => {
  it.each([
    ['en', 'Install SDK & Connect', 'Test channel', 'Enable'],
    ['zh', '安装组件并连接', '测试频道', '启用'],
  ] as const)(
    'shows missing packages and repair action in %s',
    async (language, install, test, enable) => {
      createApi();
      render(<OriaCoreChannelsSettingsSection language={language} />);

      expect(await screen.findByRole('button', { name: install })).toBeEnabled();
      expect(screen.getByText(/lark-oapi/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: test })).toBeDisabled();
      expect(screen.getByRole('button', { name: enable })).toBeDisabled();
    }
  );

  it('installs with unsaved credentials, prevents repeated installs, clears inputs and refreshes SDK readiness', async () => {
    const api = createApi();
    const pending = deferred<Awaited<ReturnType<typeof api.updateMessagingPlatform>>>();
    const complete = api.updateMessagingPlatform.getMockImplementation()!;
    api.updateMessagingPlatform.mockImplementationOnce(() => pending.promise);
    render(<OriaCoreChannelsSettingsSection language="en" />);
    const install = await screen.findByRole('button', { name: 'Install SDK & Connect' });
    const appId = screen.getByLabelText('App ID') as HTMLInputElement;
    const secret = screen.getByLabelText('App Secret') as HTMLInputElement;
    fireEvent.change(appId, { target: { value: 'unsaved-app-id' } });
    fireEvent.change(secret, { target: { value: 'unsaved-app-secret' } });
    fireEvent.click(install);

    await waitFor(() =>
      expect(api.updateMessagingPlatform).toHaveBeenCalledWith({
        profile: null,
        platformId: 'feishu',
        enabled: true,
        fields: { FEISHU_APP_ID: 'unsaved-app-id', FEISHU_APP_SECRET: 'unsaved-app-secret' },
        clearFields: [],
        installDependencies: true,
      })
    );
    expect(screen.getByRole('button', { name: 'Installing SDK…' })).toBeDisabled();
    expect(appId).toBeDisabled();
    expect(secret).toBeDisabled();
    fireEvent.click(install);
    expect(api.updateMessagingPlatform).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Save channel' })).toBeDisabled();

    await act(async () =>
      pending.resolve(await complete(api.updateMessagingPlatform.mock.calls[0]![0]))
    );
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Install SDK & Connect' })).toBeNull()
    );
    expect(appId.value).toBe('');
    expect(secret.value).toBe('');
    expect(api.listMessagingPlatforms).toHaveBeenCalledTimes(2);
    expect(api.restartMessagingPlatform).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Test channel' })).toBeEnabled();
  });

  it.each([
    ['en', 'Install SDK & Connect', 'Could not install channel components. Please retry.'],
    ['zh', '安装组件并连接', '频道组件安装失败，请重试。'],
  ] as const)(
    'offers a safe retry after installation fails in %s',
    async (language, install, error) => {
      const api = createApi();
      api.updateMessagingPlatform.mockRejectedValueOnce(
        new Error('/private/sdk/pip: secret stderr')
      );
      render(<OriaCoreChannelsSettingsSection language={language} />);
      fireEvent.click(await screen.findByRole('button', { name: install }));

      expect(await screen.findByRole('alert')).toHaveTextContent(error);
      expect(document.body.textContent).not.toContain('/private/sdk');
      expect(document.body.textContent).not.toContain('secret stderr');
      expect(screen.getByRole('button', { name: install })).toBeEnabled();
      fireEvent.click(screen.getByRole('button', { name: install }));
      await waitFor(() => expect(screen.queryByRole('button', { name: install })).toBeNull());
      expect(screen.queryByRole('alert')).toBeNull();
      expect(api.updateMessagingPlatform).toHaveBeenCalledTimes(2);
    }
  );
});
