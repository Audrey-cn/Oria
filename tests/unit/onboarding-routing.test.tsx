import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OnboardingWizard } from '../../src/Onboarding';
import { useAppStore } from '../../src/stores/useAppStore';

const originalSettings = useAppStore.getState().settings;
const scan = vi.fn();
const importData = vi.fn();
const diagnoseProviderDraft = vi.fn();
const saveModelProviderKey = vi.fn();
const initialize = vi.fn();
const upsertCustomModelProvider = vi.fn();
const setModel = vi.fn();

beforeEach(() => {
  localStorage.clear();
  useAppStore.setState({
    settings: {
      ...originalSettings,
      language: 'zh',
      defaultLandingMode: 'workbench',
      autoDreamEnabled: false,
      dreamConsolidationMode: 'off',
    },
    pendingLaunchTask: null,
  });
  vi.resetAllMocks();
  scan.mockResolvedValue([]);
  diagnoseProviderDraft.mockResolvedValue({ ok: true, models: [{ id: 'gpt-4o' }] });
  initialize.mockResolvedValue({ ok: true });
  upsertCustomModelProvider.mockResolvedValue({ slug: 'custom-example' });
  setModel.mockResolvedValue({ confirmationRequired: false });
  vi.stubGlobal('electronAPI', {
    workspaceMigration: { scan, import: importData },
    modelSettings: { diagnoseProviderDraft },
    oriaCore: { saveModelProviderKey, upsertCustomModelProvider, setModel },
    oriaCoreInitialization: { initialize, status: async () => ({ initialized: false }) },
  });
});

afterEach(() => {
  cleanup();
  useAppStore.setState({ settings: originalSettings, pendingLaunchTask: null });
  vi.unstubAllGlobals();
});

async function start(mode: 'live' | 'preview' = 'live') {
  const onClose = vi.fn();
  const view = await act(async () => render(<OnboardingWizard mode={mode} onClose={onClose} />));
  fireEvent.click(screen.getByRole('button', { name: '下一步' }));
  return { ...view, onClose };
}

const connect = () => fireEvent.click(screen.getByRole('button', { name: '连接并继续' }));
const skip = () => fireEvent.click(screen.getByRole('button', { name: '先体验界面，稍后配置' }));
const launch = () => fireEvent.click(screen.getByRole('button', { name: '进入工作台' }));
const confirmSaveKey = () => fireEvent.click(screen.getByRole('button', { name: '保存密钥' }));
const fillKey = () =>
  fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'fixture-key' } });

it.each(['live', 'preview'] as const)(
  'offers an optional import inside Step 2 in %s',
  async (mode) => {
    scan.mockResolvedValue([
      { id: 'claude-code', label: 'Claude Code', detected: true },
      { id: 'cursor', label: 'Cursor', detected: false },
    ]);
    importData.mockResolvedValue({ imported: 4, memoriesDistilled: 2 });
    const { container, onClose } = await start(mode);
    expect(importData).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '选择要带入的资料' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Claude Code/ }));
    expect(screen.queryByRole('checkbox', { name: /Cursor/ })).toBeNull();
    const categories = within(screen.getByRole('group', { name: '资料类别' }));
    for (const box of categories.getAllByRole('checkbox')) fireEvent.click(box);
    fireEvent.click(screen.getByRole('button', { name: '导入所选内容' }));
    if (mode === 'live') {
      expect(await screen.findByText('已导入 4 项，提炼记忆 2 条。')).toBeTruthy();
      expect(importData).toHaveBeenCalledWith({
        sourceIds: ['claude-code'],
        categories: ['config', 'history', 'memories', 'tasks'],
      });
    } else {
      expect(await screen.findByText('预览模式不会导入数据。')).toBeTruthy();
      expect(importData).not.toHaveBeenCalled();
    }
    expect(initialize).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(container.querySelectorAll('.onboarding-step-dot')).toHaveLength(3);
    skip();
    expect(screen.getByRole('heading', { name: '选择你的起点' })).toBeTruthy();
  }
);

it('does not initialize an existing profile again when status arrives after the last click', async () => {
  let resolveStatus!: (value: {
    initialized: boolean;
    busy: boolean;
    sourceAvailable: boolean;
  }) => void;
  const pending = new Promise<{ initialized: boolean; busy: boolean; sourceAvailable: boolean }>(
    (resolve) => {
      resolveStatus = resolve;
    }
  );
  window.electronAPI.oriaCoreInitialization.status = vi.fn(() => pending);
  const { onClose } = await start();
  skip();
  launch();
  expect(initialize).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => resolveStatus({ initialized: true, busy: false, sourceAvailable: false }));
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(initialize).not.toHaveBeenCalled();
});

it('defers native agent migration until the user enters the chosen space', async () => {
  window.electronAPI.oriaCoreInitialization.status = vi.fn(async () => ({
    initialized: false,
    busy: false,
    sourceAvailable: true,
  }));
  const { onClose } = await start();
  fireEvent.click(screen.getByRole('button', { name: '选择要带入的资料' }));
  fireEvent.click(screen.getByRole('checkbox', { name: /本机 Agent 数据/ }));
  fireEvent.click(screen.getByRole('button', { name: '导入所选内容' }));
  expect(screen.getByText('将在进入空间时导入本机 Agent 数据。')).toBeTruthy();
  expect(initialize).not.toHaveBeenCalled();
  skip();
  expect(initialize).not.toHaveBeenCalled();
  launch();
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(initialize).toHaveBeenCalledExactlyOnceWith({ mode: 'import' });
});

it('keeps advanced fields collapsed by default and fills them from a quick preset', async () => {
  await start();
  const protocols = within(screen.getByRole('group', { name: '模型提供商' }));
  expect(protocols.getAllByRole('button').map((button) => button.textContent)).toEqual([
    'OpenAI 兼容',
    'Anthropic 兼容',
    '自定义',
  ]);
  expect(screen.getByLabelText('API Key')).toBeTruthy();
  const advanced = screen.getByText('高级').closest('details')!;
  expect(advanced.open).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'DeepSeek' }));
  expect(advanced.open).toBe(false);
  fireEvent.click(screen.getByText('高级'));
  expect(advanced.open).toBe(true);
  expect(screen.getByLabelText<HTMLInputElement>('API Base URL').value).toBe(
    'https://api.deepseek.com/v1'
  );
  expect(screen.getByLabelText<HTMLInputElement>('模型名称').value).toBe('deepseek-chat');
  fillKey();
  fireEvent.click(screen.getByRole('button', { name: '测试连接' }));
  expect(await screen.findByText('连接成功。')).toBeTruthy();
  expect(diagnoseProviderDraft).toHaveBeenCalledWith({
    apiKey: 'fixture-key',
    providerId: 'openai',
    providerType: 'openai-compatible',
    baseUrl: 'https://api.deepseek.com/v1',
  });
  expect(saveModelProviderKey).not.toHaveBeenCalled();
  expect(initialize).not.toHaveBeenCalled();
});

it.each([
  ['自定义', 'chat_completions'],
  ['OpenAI 兼容', 'chat_completions'],
  ['Anthropic 兼容', 'anthropic_messages'],
])(
  'saves the %s endpoint after initialization, using the returned slug',
  async (protocol, apiMode) => {
    const { onClose } = await start();
    fireEvent.click(screen.getByRole('button', { name: protocol }));
    fireEvent.change(screen.getByLabelText('API Base URL'), {
      target: { value: 'https://api.example.com/v1' },
    });
    fillKey();
    fireEvent.change(screen.getByLabelText('模型名称'), { target: { value: 'my-model' } });
    connect();
    const dream = await screen.findByRole<HTMLInputElement>('switch', { name: '夜间灵感' });
    expect(initialize).not.toHaveBeenCalled();
    expect(saveModelProviderKey).not.toHaveBeenCalled();
    expect(dream.disabled).toBe(false);
    expect(dream.checked).toBe(false);
    fireEvent.click(dream);
    launch();
    // Registering the endpoint and storing its key still need one explicit consent.
    expect(await screen.findByText('保存这个 API Key？')).toBeTruthy();
    expect(upsertCustomModelProvider).not.toHaveBeenCalled();
    expect(saveModelProviderKey).not.toHaveBeenCalled();
    confirmSaveKey();
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(upsertCustomModelProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        baseUrl: 'https://api.example.com/v1',
        defaultModel: 'my-model',
        apiMode,
      })
    );
    expect(saveModelProviderKey).toHaveBeenCalledWith({
      profile: null,
      provider: 'custom-example',
      apiKey: 'fixture-key',
    });
    expect(setModel).toHaveBeenCalledWith({
      profile: null,

      scope: 'profile',
      provider: 'custom-example',
      model: 'my-model',
    });
    expect(initialize.mock.invocationCallOrder[0]).toBeLessThan(
      upsertCustomModelProvider.mock.invocationCallOrder[0]
    );
    expect(useAppStore.getState().settings).toMatchObject({
      autoDreamEnabled: true,
      dreamConsolidationMode: 'light-model',
    });
  }
);

it('lets the user choose a discovered model before connecting', async () => {
  const { onClose } = await start();
  diagnoseProviderDraft.mockResolvedValue({
    ok: true,
    models: [{ id: 'other-model' }, { id: 'gpt-4o' }],
  });
  fillKey();
  connect();
  fireEvent.click(await screen.findByRole('button', { name: /gpt-4o/ }));
  connect();
  expect(await screen.findByRole('heading', { name: '选择你的起点' })).toBeTruthy();
  launch();
  // The credential needs its own consent before anything is written or enabled.
  expect(await screen.findByText('保存这个 API Key？')).toBeTruthy();
  expect(saveModelProviderKey).not.toHaveBeenCalled();
  expect(setModel).not.toHaveBeenCalled();
  confirmSaveKey();
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(saveModelProviderKey).toHaveBeenCalledExactlyOnceWith({
    profile: null,
    provider: 'openai',
    apiKey: 'fixture-key',
  });
  expect(setModel).toHaveBeenCalledWith({
    profile: null,

    scope: 'profile',
    provider: 'openai',
    model: 'gpt-4o',
  });
  expect(useAppStore.getState().settings.autoDreamEnabled).toBe(false);
});

it('isolates presets and protocols for both testing and saving, and restores only the matching draft', async () => {
  await start();
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  const key = () => screen.getByLabelText<HTMLInputElement>('API Key').value;
  expect(screen.getByText(/https:\/\/api.openai.com/)).toBeTruthy();
  click('DeepSeek');
  fillKey();
  click('Qwen');
  expect(key()).toBe('');
  expect(screen.getByText(/dashscope.aliyuncs.com/)).toBeTruthy();
  fireEvent.click(screen.getByText('高级'));
  click('测试连接');
  expect(screen.getByRole('status').textContent).toContain('请填写 API Key');
  click('Anthropic 兼容');
  expect(screen.getByText(/api.anthropic.com/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText('API Base URL'), {
    target: { value: 'https://api.deepseek.com/v1' },
  });
  expect(key()).toBe('');
  connect();
  expect(diagnoseProviderDraft).not.toHaveBeenCalled();
  click('OpenAI 兼容');
  click('DeepSeek');
  expect(key()).toBe('fixture-key');
  connect();
  await screen.findByRole('heading', { name: '选择你的起点' });
  expect(diagnoseProviderDraft).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      apiKey: 'fixture-key',
      baseUrl: 'https://api.deepseek.com/v1',
    })
  );
});

it('keeps a key on same-origin path edits and separates schemes, ports, hosts and invalid URLs', async () => {
  await start();
  fireEvent.click(screen.getByRole('button', { name: '自定义' }));
  const changeUrl = (value: string) =>
    fireEvent.change(screen.getByLabelText('API Base URL'), { target: { value } });
  const key = () => screen.getByLabelText<HTMLInputElement>('API Key');
  expect(key().disabled).toBe(true);
  changeUrl('https://EXAMPLE.test:443/v1');
  fillKey();
  changeUrl('https://example.test/v2');
  expect(key().value).toBe('fixture-key');
  for (const url of [
    'http://example.test',
    'https://example.test:444',
    'https://other.test',
    'https://me@example.test',
    'https://',
  ]) {
    changeUrl(url);
    expect(key().value).toBe('');
    connect();
  }
  expect(diagnoseProviderDraft).not.toHaveBeenCalled();
  changeUrl('https://example.test');
  expect(key().value).toBe('fixture-key');
});

it('ignores a pending connect result after switching away and back', async () => {
  let resolve!: (value: { ok: boolean }) => void;
  diagnoseProviderDraft.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      })
  );
  await start();
  fireEvent.click(screen.getByRole('button', { name: 'DeepSeek' }));
  fillKey();
  connect();
  fireEvent.click(screen.getByRole('button', { name: 'Qwen' }));
  fireEvent.click(screen.getByRole('button', { name: 'DeepSeek' }));
  await act(async () => resolve({ ok: true }));
  expect(screen.getByRole('heading', { name: '接入模型' })).toBeTruthy();
  expect(screen.queryByRole('status')).toBeNull();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '连接并继续' }).disabled).toBe(
    false
  );
});

it('shows a credential-free preview and routes to model settings without diagnosing or saving', async () => {
  const { onClose } = await start('preview');
  fireEvent.click(screen.getByText('高级'));
  expect(screen.getByText(/预览不会测试连接或保存密钥/)).toBeTruthy();
  expect(screen.queryByLabelText('API Key')).toBeNull();
  expect(screen.queryByText('测试连接')).toBeNull();
  expect(screen.queryByText('连接并继续')).toBeNull();
  expect(screen.queryByText('连接成功。')).toBeNull();
  const open = vi.fn();
  window.addEventListener('oria:open-settings', open, { once: true });
  try {
    fireEvent.click(screen.getByRole('button', { name: '前往模型设置' }));
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ detail: { view: 'models' } }));
    expect(onClose).toHaveBeenCalledOnce();
  } finally {
    window.removeEventListener('oria:open-settings', open);
  }
  expect(diagnoseProviderDraft).not.toHaveBeenCalled();
  expect(saveModelProviderKey).not.toHaveBeenCalled();
  expect(initialize).not.toHaveBeenCalled();
});

it('navigates within the settings panel that opened the preview when available', async () => {
  const onOpenModels = vi.fn();
  const onClose = vi.fn();
  await act(async () =>
    render(<OnboardingWizard mode="preview" onClose={onClose} onOpenModels={onOpenModels} />)
  );
  fireEvent.click(screen.getByRole('button', { name: '下一步' }));
  fireEvent.click(screen.getByRole('button', { name: '前往模型设置' }));
  expect(onClose).toHaveBeenCalledOnce();
  expect(onOpenModels).toHaveBeenCalledOnce();
  expect(diagnoseProviderDraft).not.toHaveBeenCalled();
});

it('lets the user skip following a failed save, and never enables Dream for that connection', async () => {
  saveModelProviderKey.mockRejectedValue(new Error('unavailable'));
  const { onClose } = await start();
  fillKey();
  connect();
  fireEvent.click(await screen.findByRole('button', { name: /gpt-4o/ }));
  connect();
  fireEvent.click(await screen.findByRole('switch', { name: '夜间灵感' }));
  launch();
  // Finishing alone never writes a credential: its own consent comes first.
  expect(await screen.findByText('保存这个 API Key？')).toBeTruthy();
  expect(saveModelProviderKey).not.toHaveBeenCalled();
  confirmSaveKey();
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
  expect(useAppStore.getState().settings.autoDreamEnabled).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: '返回' }));
  expect(screen.getByLabelText<HTMLInputElement>('API Key').value).toBe('fixture-key');
  skip();
  expect(screen.getByRole<HTMLInputElement>('switch', { name: '夜间灵感' }).disabled).toBe(true);
  launch();
  await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(initialize).toHaveBeenCalledTimes(1);
  expect(saveModelProviderKey).toHaveBeenCalledTimes(1);
  expect(useAppStore.getState().settings.autoDreamEnabled).toBe(false);
});

it('skips immediately during an in-flight connection attempt and ignores its late result', async () => {
  let resolveDiagnosis!: (value: { ok: boolean }) => void;
  diagnoseProviderDraft.mockImplementation(
    () =>
      new Promise((resolve) => {
        resolveDiagnosis = resolve;
      })
  );
  await start();
  fillKey();
  connect();
  skip();
  expect(screen.getByRole('heading', { name: '选择你的起点' })).toBeTruthy();
  await act(async () => resolveDiagnosis({ ok: true }));
  expect(screen.getByRole<HTMLInputElement>('switch', { name: '夜间灵感' }).disabled).toBe(true);
  expect(saveModelProviderKey).not.toHaveBeenCalled();
});
