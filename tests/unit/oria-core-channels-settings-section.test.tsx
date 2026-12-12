import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { OriaCoreChannelsSettingsSection } from '../../src/features/oria-channels';
import type {
  OriaCorePairingRequest,
  OriaCoreMessagingUpdateInput,
} from '../../src/features/oria-channels';

function createMessagingApi() {
  const api = {
    listMessagingPlatforms: vi.fn(async ({ profile }: { profile: string | null }) => ({
      profile,
      pendingPairingCount: 1,
      platforms: [
        {
          id: 'feishu',
          name: 'Feishu',
          enabled: true,
          configured: true,
          state: 'connected',
          gatewayRunning: true,
          errorMessage: null,
          restartGeneration: null,
          fields: [
            {
              key: 'domain',
              label: 'Region',
              description: 'Region',
              required: false,
              advanced: false,
              isSet: true,
            },
            {
              key: 'FEISHU_APP_ID',
              label: 'App ID',
              description: 'Feishu App ID',
              required: true,
              advanced: false,
              isSet: true,
            },
          ],
        },
        {
          id: 'telegram',
          name: 'Telegram',
          enabled: false,
          configured: false,
          state: null,
          gatewayRunning: false,
          errorMessage: null,
          restartGeneration: null,
          fields: [
            {
              key: 'TELEGRAM_BOT_TOKEN',
              label: 'Bot token',
              description: 'Bot token',
              required: true,
              advanced: false,
              isSet: false,
            },
            {
              key: 'TELEGRAM_PROXY',
              label: 'Proxy',
              description: 'Proxy',
              required: false,
              advanced: true,
              isSet: false,
            },
          ],
        },
      ],
    })),
    updateMessagingPlatform: vi.fn(async (input: OriaCoreMessagingUpdateInput) => ({
      ok: true as const,
      profile: input.profile,
      platformId: input.platformId,
      generation: 'generation-1',
    })),
    restartMessagingPlatform: vi.fn(
      async (input: { profile: string | null; platformId: string; generation: string }) => ({
        ok: true as const,
        profile: input.profile,
        platformId: input.platformId,
        generation: input.generation,
      })
    ),
    testMessagingPlatform: vi.fn(async (input: { profile: string | null; platformId: string }) => ({
      ok: true,
      profile: input.profile,
      platformId: input.platformId,
      state: 'connected',
      message: 'ok',
    })),
    listMessagingPairings: vi.fn(async ({ profile }: { profile: string | null }) => ({
      profile,
      pending: [
        {
          profile,
          platform: 'telegram',
          requestId: 'request-1',
          userId: 'user-1',
          userName: 'Fixture User',
        },
      ] satisfies OriaCorePairingRequest[],
      approved: [] satisfies OriaCorePairingRequest[],
    })),
    approveMessagingPairing: vi.fn(async (request: OriaCorePairingRequest) => ({
      ok: true as const,
      profile: request.profile,
      platform: request.platform,
      requestId: request.requestId,
      userId: request.userId,
    })),
    revokeMessagingPairing: vi.fn(async (request: OriaCorePairingRequest) => ({
      ok: true as const,
      profile: request.profile,
      platform: request.platform,
      userId: request.userId,
    })),
  };
  return api;
}

function renderSection(props: React.ComponentProps<typeof OriaCoreChannelsSettingsSection> = {}) {
  let renderer: RenderedTree | null = null;
  act(() => {
    renderer = create(<OriaCoreChannelsSettingsSection language="en" {...props} />);
  });
  return renderer!;
}

async function flushMutations() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function selectPlatform(renderer: RenderedTree, platformId: string) {
  // 新交互：可搜索下拉选择器——先点触发钮展开列表，再点目标平台项。
  const trigger = renderer.root.find((node) => node.props['data-channel-picker-trigger'] === true);
  act(() => {
    trigger.props.onClick();
  });
  const row = renderer.root.find(
    (node) => node.props.role === 'option' && node.props['data-channel-platform'] === platformId
  );
  act(() => {
    row.props.onClick();
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('OriaCoreChannelsSettingsSection', () => {
  it('renders a fail-closed unavailable state without the Hermes bridge', () => {
    vi.stubGlobal('window', { electronAPI: undefined });

    const renderer = renderSection();

    expect(renderer.root.findByProps({ role: 'status' })).toBeTruthy();
    expect(renderer.root.findAllByProps({ 'data-oria-channels-settings': true })).toHaveLength(0);
  });

  it('loads platforms and pairings for the default Agent profile', async () => {
    const api = createMessagingApi();
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const renderer = renderSection();

    await flushMutations();

    expect(api.listMessagingPlatforms).toHaveBeenCalledWith({ profile: null });
    expect(api.listMessagingPairings).toHaveBeenCalledWith({ profile: null });
    // picker 关闭态：触发钮承载当前选中平台；展开后列表含全部平台。
    const trigger = renderer.root.find(
      (node) => node.props['data-channel-picker-trigger'] === true
    );
    expect(trigger.props['data-channel-platform']).toBe('feishu');
    act(() => {
      trigger.props.onClick();
    });
    const platformRows = renderer.root.findAll(
      (node) => typeof node.props['data-channel-platform'] === 'string'
    );
    expect(platformRows.map((node) => node.props['data-channel-platform'])).toEqual([
      'feishu',
      'feishu',
      'telegram',
    ]);
    expect(renderer.root.findAllByProps({ 'data-channel-detail': 'feishu' })).toHaveLength(1);
  });

  it('shows the pending pairing request on the matching platform', async () => {
    const api = createMessagingApi();
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const renderer = renderSection();
    await flushMutations();

    selectPlatform(renderer, 'telegram');
    await flushMutations();

    const approve = renderer.root.find(
      (node) => node.props['data-channel-approve-pairing'] === true
    );
    await act(async () => {
      await approve.props.onClick();
    });

    expect(api.approveMessagingPairing).toHaveBeenCalledWith(
      expect.objectContaining({ platform: 'telegram', requestId: 'request-1' })
    );
  });

  it('chooses a region without guessing the saved value or exposing app credentials', async () => {
    const api = createMessagingApi();
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const renderer = renderSection();
    await flushMutations();
    selectPlatform(renderer, 'feishu');
    const region = renderer.root.findByProps({ 'data-channel-field': 'domain' });
    expect(region.type).toBe('select');
    expect(region.props.defaultValue).toBe('');
    expect(region.findAllByType('option').map((option) => option.props.value)).toEqual([
      '',
      'feishu',
      'lark',
    ]);
    expect(renderer.root.findByProps({ 'data-channel-field': 'FEISHU_APP_ID' }).props.type).toBe(
      'password'
    );
    const node = { value: '' };
    act(() => region.props.ref(node));
    node.value = 'lark';
    await act(async () => {
      await renderer.root.findByProps({ 'data-channel-save': true }).props.onClick();
    });
    expect(api.updateMessagingPlatform).toHaveBeenCalledWith(
      expect.objectContaining({ platformId: 'feishu', fields: { domain: 'lark' } })
    );
    expect(node.value).toBe('');
  });

  it('keeps advanced fields collapsed until revealed and submits only filled secrets', async () => {
    const api = createMessagingApi();
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const renderer = renderSection();
    await flushMutations();

    selectPlatform(renderer, 'telegram');

    expect(
      renderer.root.findAllByProps({ 'data-channel-field': 'TELEGRAM_BOT_TOKEN' })
    ).toHaveLength(1);
    expect(renderer.root.findAllByProps({ 'data-channel-field': 'TELEGRAM_PROXY' })).toHaveLength(
      0
    );

    const advancedToggle = renderer.root.find(
      (node) => node.props['data-channel-advanced-toggle'] === true
    );
    act(() => {
      advancedToggle.props.onClick();
    });
    expect(renderer.root.findAllByProps({ 'data-channel-field': 'TELEGRAM_PROXY' })).toHaveLength(
      1
    );

    const tokenInput = renderer.root.find(
      (node) => node.props['data-channel-field'] === 'TELEGRAM_BOT_TOKEN'
    );
    let capturedNode: { value: string } | null = null;
    capturedNode = { value: '' };
    act(() => {
      tokenInput.props.ref(capturedNode);
    });
    capturedNode.value = 'secret-token';

    const save = renderer.root.find((node) => node.props['data-channel-save'] === true);
    await act(async () => {
      await save.props.onClick();
    });

    expect(api.updateMessagingPlatform).toHaveBeenCalledWith({
      profile: null,
      platformId: 'telegram',
      enabled: null,
      fields: { TELEGRAM_BOT_TOKEN: 'secret-token' },
      clearFields: [],
    });
    expect(capturedNode.value).toBe('');
  });

  it('scopes the channel inventory to the selected Agent profile', async () => {
    const api = createMessagingApi();
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    const renderer = renderSection({
      profiles: [null, 'work'],
      defaultProfile: 'work',
    });
    await flushMutations();

    expect(api.listMessagingPlatforms).toHaveBeenCalledWith({ profile: 'work' });
    const profileSelect = renderer.root
      .findByProps({ 'data-channels-profile-select': true })
      .findByType('select');
    expect(profileSelect.props.value).toBe(JSON.stringify('work'));

    await act(async () => {
      await profileSelect.props.onChange({ target: { value: JSON.stringify(null) } });
    });

    expect(api.listMessagingPlatforms).toHaveBeenCalledWith({ profile: null });
  });
});
