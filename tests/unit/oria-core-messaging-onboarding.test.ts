import { afterEach, describe, expect, it, vi } from 'vitest';
import { gunzipSync } from 'node:zlib';
import {
  createMessagingOnboarding,
  feishuCreationPage,
} from '../../electron/modules/oria-engine/messaging-onboarding';
import { messagingCatalog } from '../../electron/modules/oria-engine/service-parsers';
import type { OriaCoreSupervisorPort } from '../../electron/modules/oria-engine/service-types';
import { createOriaCoreRuntimeApi } from '../../electron/preload-api/oria-engine';
import { shell } from 'electron';

vi.mock('electron', () => ({ shell: { openExternal: vi.fn(async () => {}) } }));

const input = {
  profile: 'work',
  platformId: 'telegram',
  attempt: 'b'.repeat(32),
  action: 'start',
} as const;
const url = 'https://t.me/newbot/HermesSetupBot/oria_example_bot?name=Oria';

function harness(link = url, identity = '123') {
  const request = vi.fn(async (_method: string, { action, ...scope }: Record<string, unknown>) => {
    if (action === 'start')
      return { ...scope, status: 'waiting', url: link, identity: '', remaining_ms: 60000 };
    if (action === 'status')
      return { ...scope, status: 'ready', url: '', identity, remaining_ms: 59000 };
    if (action === 'apply') return { ...scope, status: 'saved', generation: 'f'.repeat(16) };
    return { ...scope, status: 'cancelled' };
  });
  const setup = createMessagingOnboarding({ request } as unknown as OriaCoreSupervisorPort);
  const api = createOriaCoreRuntimeApi({
    invoke: (_: string, p: typeof input) => setup.run(1, p),
  } as never);
  return { api, request, setup };
}

afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe('desktop channel setup', () => {
  it('accepts only a QR flag from supported inventories and keeps older inventories usable', () => {
    const parse = (extra: Record<string, unknown>) =>
      messagingCatalog(
        {
          profile: 'work',
          pending_pairing_count: 0,
          platforms: [
            {
              id: 'whatsapp',
              name: 'WhatsApp',
              enabled: false,
              configured: false,
              state: null,
              gateway_running: false,
              error_message: null,
              restart_generation: null,
              fields: [],
              ...extra,
            },
          ],
        },
        'work'
      ).platforms[0];
    expect(parse({})).not.toHaveProperty('qrAvailable');
    expect(parse({ qr_available: true })).toHaveProperty('qrAvailable', true);
    for (const id of ['feishu', 'dingtalk', 'wecom', 'qqbot']) {
      expect(parse({ id, qr_available: true })).toHaveProperty('qrAvailable', true);
    }
    expect(() => parse({ id: 'wecom_callback', qr_available: true })).toThrow();
    expect(parse({ qr_available: false })).toHaveProperty('qrAvailable', false);
    expect(() => parse({ qr_available: 'true' })).toThrow();
    expect(() => parse({ qr_available: true, id: 'telegram' })).toThrow();
    expect(() => parse({ qr_available: true, node: '/private/bin' })).toThrow();
  });
  it.each([
    [
      'dingtalk',
      'https://open-dev.dingtalk.com/openapp/registration/openClaw?user_code=CODE-1234&source=DING_DWS_CLAW',
      'ding12345',
    ],
    [
      'wecom',
      'https://work.weixin.qq.com/ai/qc/c?s=fixture1234&hide_more_btn=1&for_native=1',
      'bot-1234',
    ],
    [
      'qqbot',
      'https://q.qq.com/qqbot/openclaw/connect.html?task_id=mock_ticket&_wv=2&source=oria',
      '12345678/owner_1',
    ],
    [
      'qqbot',
      'https://q.qq.com/qqbot/openclaw/connect.html?task_id=task2&_wv=2&source=oria',
      '12345678',
    ],
  ] as const)(
    'keeps %s registration local, validates its identity and applies once',
    async (platformId, link, identity) => {
      const start = { ...input, platformId };
      const { api, request } = harness(link, identity);
      const first = await api.messagingOnboarding(start);
      expect(first.qr).toMatch(/^data:image\/gif;base64,R0lG/);
      expect(JSON.stringify(first)).not.toContain(link);
      await expect(api.messagingOnboarding({ ...start, action: 'open' })).rejects.toThrow();
      await expect(api.messagingOnboarding({ ...start, action: 'apply' })).rejects.toThrow();
      await expect(api.messagingOnboarding({ ...start, action: 'status' })).resolves.toMatchObject({
        status: 'ready',
        identity,
        qr: '',
      });
      await expect(api.messagingOnboarding({ ...start, action: 'apply' })).resolves.toMatchObject({
        status: 'saved',
      });
      await expect(api.messagingOnboarding({ ...start, action: 'apply' })).rejects.toThrow();
      expect(request.mock.calls.map(([, p]) => p.action)).toEqual(['start', 'status', 'apply']);
      for (const badLink of [
        link + '&redirect=evil',
        link.replace('https://', 'https://evil.invalid/'),
        url,
      ]) {
        await expect(harness(badLink).api.messagingOnboarding(start)).rejects.toThrow();
      }
      const bad = harness(link, 'bad/email@example.org').api;
      await bad.messagingOnboarding(start);
      await expect(bad.messagingOnboarding({ ...start, action: 'status' })).rejects.toThrow();
      expect(shell.openExternal).not.toHaveBeenCalled();
    }
  );

  it('creates a local image, launches only the validated Telegram link, and applies once', async () => {
    const { request, api } = harness();
    const first = await api.messagingOnboarding(input);
    expect(first.status).toBe('waiting');
    expect(first.qr).toMatch(/^data:image\/gif;base64,R0lG/);
    expect(shell.openExternal).not.toHaveBeenCalled();
    expect(JSON.stringify(first)).not.toContain(url);
    const key = request.mock.calls[0]![1].key as string;
    expect(key).not.toBe(input.attempt);
    expect(JSON.stringify(first)).not.toContain(key);
    await api.messagingOnboarding({ ...input, action: 'open' });
    expect(shell.openExternal).toHaveBeenCalledWith(url);
    await expect(api.messagingOnboarding({ ...input, action: 'apply' })).rejects.toThrow();
    const ready = await api.messagingOnboarding({ ...input, action: 'status' });
    expect(ready).toMatchObject({ status: 'ready', identity: '123', qr: '' });
    await expect(api.messagingOnboarding({ ...input, action: 'apply' })).resolves.toMatchObject({
      status: 'saved',
    });
    await expect(api.messagingOnboarding({ ...input, action: 'apply' })).rejects.toThrow();
    expect(request.mock.calls.map(([, p]) => p.action)).toEqual(['start', 'status', 'apply']);
  });

  it('only images a Tencent liteapp link for WeChat and never opens it externally', async () => {
    const { api } = harness('https://liteapp.weixin.qq.com/q/fixture');
    const start = { ...input, platformId: 'weixin' as const };
    const result = await api.messagingOnboarding(start);
    expect(result.qr).toMatch(/^data:image\/gif;base64,R0lG/);
    expect(JSON.stringify(result)).not.toContain('liteapp');
    await expect(api.messagingOnboarding({ ...start, action: 'open' })).rejects.toThrow();
    await expect(harness(url).api.messagingOnboarding(start)).rejects.toThrow();
    await api.messagingOnboarding({ ...start, action: 'cancel' });
    expect(shell.openExternal).not.toHaveBeenCalled();
  });

  it('checks the Feishu registration URL and creator before enabling apply', async () => {
    const link = 'https://open.feishu.cn/page/launcher?user_code=ABCD-1234';
    const query = new URL(feishuCreationPage(link)).searchParams;
    expect(query.get('createOnly')).toBe('true');
    expect(query.get('source')).toBe('oria');
    expect(query.has('from')).toBe(false);
    expect(
      JSON.parse(gunzipSync(Buffer.from(query.get('addons')!, 'base64url')).toString())
    ).toEqual({
      preset: false,
      scopes: { tenant: ['im:message.p2p_msg:readonly', 'im:message:send_as_bot'] },
      events: { items: { tenant: ['im.message.receive_v1'] } },
      callbacks: { items: ['card.action.trigger'] },
    });
    const identity = 'lark/cli_example123/ou_example123';
    const start = { ...input, platformId: 'feishu' as const };
    const { api } = harness(link, identity);
    const first = await api.messagingOnboarding(start);
    expect(first.qr).toMatch(/^data:image\/gif;base64,R0lG/);
    expect(JSON.stringify(first)).not.toContain('ABCD-1234');
    await expect(api.messagingOnboarding({ ...start, action: 'open' })).rejects.toThrow();
    await expect(api.messagingOnboarding({ ...start, action: 'apply' })).rejects.toThrow();
    await expect(api.messagingOnboarding({ ...start, action: 'status' })).resolves.toMatchObject({
      identity,
    });
    await api.messagingOnboarding({ ...start, action: 'apply' });
    await expect(harness(link + '&redirect=evil').api.messagingOnboarding(start)).rejects.toThrow();
    const bad = harness(link).api;
    await bad.messagingOnboarding(start);
    await expect(bad.messagingOnboarding({ ...start, action: 'status' })).rejects.toThrow();
    expect(shell.openExternal).not.toHaveBeenCalled();
  });

  it('rotates WhatsApp images without exposing the payload or allowing external launches', async () => {
    const payload = '2@ABCDEFGHIJKL,base64,fixture,ABCd==';
    const { request, api } = harness(payload);
    const start = { ...input, platformId: 'whatsapp' as const };
    const first = await api.messagingOnboarding(start);
    expect(first.qr).toMatch(/^data:image\/gif;base64,R0lG/);
    expect(JSON.stringify(first)).not.toContain(payload);
    await expect(api.messagingOnboarding({ ...start, action: 'open' })).rejects.toThrow();
    request.mockImplementationOnce(async (_, { action: _action, ...scope }) => ({
      ...scope,
      status: 'waiting',
      url: payload.replace('ABC', 'DEF'),
      identity: '',
      remaining_ms: 50000,
    }));
    const next = await api.messagingOnboarding({ ...start, action: 'status' });
    expect(next.qr).not.toBe(first.qr);
    expect(shell.openExternal).not.toHaveBeenCalled();
    await api.messagingOnboarding({ ...start, action: 'cancel' });
    await expect(harness(url).api.messagingOnboarding(start)).rejects.toThrow();
  });

  it('ties access to the requesting window, profile, platform and attempt and cancels on switch', async () => {
    const { request, setup } = harness();
    await setup.run(1, input);
    const status = { ...input, action: 'status' } as const;
    await expect(setup.run(2, status)).rejects.toThrow();
    await expect(setup.run(1, { ...status, profile: null })).rejects.toThrow();
    await expect(setup.run(1, { ...status, platformId: 'weixin' })).rejects.toThrow();
    await expect(setup.run(1, { ...status, attempt: 'c'.repeat(32) })).rejects.toThrow();
    setup.cancel(1, 'work');
    expect(request).toHaveBeenCalledTimes(1);
    setup.cancel(1, 'other');
    expect(request.mock.calls[1]![1]).toMatchObject({ action: 'cancel', profile: 'work' });
    await expect(setup.run(1, status)).rejects.toThrow();
  });

  it('discards even a late start response after owner release', async () => {
    const { request, setup } = harness();
    const pending = setup.run(1, input);
    setup.cancel(1);
    await expect(pending).rejects.toThrow();
    expect(request.mock.calls.at(-1)![1].action).toBe('cancel');
  });

  it('rejects expired links, malicious URLs, and untrusted IPC additions', async () => {
    vi.useFakeTimers();
    const { api } = harness();
    await api.messagingOnboarding(input);
    vi.advanceTimersByTime(61000);
    expect((await api.messagingOnboarding({ ...input, action: 'open' })).status).toBe('expired');
    expect(shell.openExternal).not.toHaveBeenCalled();
    await expect(
      harness('https://t.me.attacker.invalid/newbot/a/b').api.messagingOnboarding(input)
    ).rejects.toThrow();
    const invoke = vi.fn(async () => ({
      attempt: input.attempt,
      status: 'saved',
      qr: '',
      identity: '',
      expiresAt: 0,
      token: 'private',
    }));
    const bridge = createOriaCoreRuntimeApi({ invoke } as never);
    await expect(bridge.messagingOnboarding({ ...input, action: 'apply' })).rejects.toThrow(
      'Channel setup could not be completed'
    );
    await expect(bridge.messagingOnboarding({ ...input, key: 'fake' } as never)).rejects.toThrow();
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});
