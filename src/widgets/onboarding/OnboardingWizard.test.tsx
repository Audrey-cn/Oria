import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OnboardingWizard } from '../../Onboarding';
import { useAppStore } from '../../stores/useAppStore';
import { botAppearanceStorageKey } from '../../shared/lib/botAppearanceStorage';

const originalSettings = useAppStore.getState().settings;

beforeEach(() => {
  localStorage.clear();
  useAppStore.setState({
    settings: { ...originalSettings, language: 'zh', userName: 'Avery' },
    pendingLaunchTask: null,
  });
});

afterEach(() => {
  cleanup();
  useAppStore.setState({ settings: originalSettings, pendingLaunchTask: null });
  vi.unstubAllGlobals();
});

it.each([
  [
    'zh',
    '小物伙伴',
    '矿物伙伴',
    ['纸船', '纸飞机', '小书', '小云', '月牙', '小星', '小杯', '小铃', '信封'],
  ],
  [
    'en',
    'Object companions',
    'Mineral companions',
    [
      'Paper Boat',
      'Paper Plane',
      'Little Book',
      'Cloud',
      'Crescent Moon',
      'Star',
      'Cup',
      'Bell',
      'Envelope',
    ],
  ],
] as const)(
  'previews all nine objects with localized controls in %s',
  async (language, objects, minerals, objectNames) => {
    useAppStore.getState().updateSettings({ language });
    const { container } = await act(async () =>
      render(<OnboardingWizard mode="preview" onClose={vi.fn()} />)
    );
    const stage = container.querySelector('.onboarding-companion-stage')!;
    expect(
      stage.querySelector('[data-object-companion="paper-boat"][data-interactive="true"]')
    ).toBeTruthy();
    const cards = within(screen.getByRole('group', { name: objects })).getAllByRole('button');
    expect(cards).toEqual(objectNames.map((name) => screen.getByRole('button', { name })));
    for (const card of cards) {
      const id = card
        .querySelector('[data-animated="false"]')
        ?.getAttribute('data-object-companion');
      expect(id).toBeTruthy();
      fireEvent.click(card);
      expect(card.getAttribute('aria-pressed')).toBe('true');
      expect(
        stage.querySelector('[data-object-companion]')?.getAttribute('data-object-companion')
      ).toBe(id);
    }
    expect(screen.queryByRole('group', { name: minerals })).toBeNull();
    expect(screen.queryByText(minerals)).toBeNull();
    fireEvent.click(cards[0]);
    expect(stage.querySelector('[data-object-companion="paper-boat"]')).toBeTruthy();
  }
);

function finishWithoutModel() {
  fireEvent.click(screen.getByRole('button', { name: '下一步' }));
  fireEvent.click(screen.getByRole('button', { name: '先体验界面，稍后配置' }));
  fireEvent.click(screen.getByRole('button', { name: '进入工作台' }));
}

it.each([
  [null, '[data-object-companion="paper-boat"]'],
  [
    { displayName: 'My chief', persona: 'nova', paletteName: 'rose-berry' },
    '[data-object-companion="paper-boat"]',
  ],
  [{ shape: 'cube' }, '[data-object-companion="paper-boat"]'],
  [
    { persona: 'sky-star', previousIdentity: { persona: 'luma' } },
    '[data-object-companion="sky-star"]',
  ],
  [{ photoDataUrl: 'data:image/png;base64,YQ==' }, 'img'],
] as const)(
  'leaves the stored appearance intact when the user accepts the current portrait',
  (entry, portrait) => {
    if (entry) localStorage.setItem(botAppearanceStorageKey, JSON.stringify({ default: entry }));
    const before = localStorage.getItem(botAppearanceStorageKey);
    const onClose = vi.fn();
    const { container } = render(<OnboardingWizard mode="live" onClose={onClose} />);
    expect(
      container.querySelector('.onboarding-companion-stage')?.querySelector(portrait)
    ).toBeTruthy();
    finishWithoutModel();
    expect(onClose).toHaveBeenCalledOnce();
    expect(localStorage.getItem(botAppearanceStorageKey)).toBe(before);
  }
);

it('can explicitly switch a saved photo to an object while keeping its name and palette', () => {
  const photo = 'data:image/png;base64,YQ==';
  localStorage.setItem(
    botAppearanceStorageKey,
    JSON.stringify({
      default: { displayName: 'My chief', paletteName: 'rose-berry', photoDataUrl: photo },
    })
  );
  const { container } = render(<OnboardingWizard mode="live" onClose={vi.fn()} />);
  expect(container.querySelector('.onboarding-companion-stage img')?.getAttribute('src')).toBe(
    photo
  );
  fireEvent.click(screen.getByRole('button', { name: '小铃' }));
  finishWithoutModel();
  const stored = JSON.parse(localStorage.getItem(botAppearanceStorageKey)!).default;
  expect(stored).toMatchObject({
    persona: 'desk-bell',
    displayName: 'My chief',
    paletteName: 'rose-berry',
    previousIdentity: { photoDataUrl: photo },
  });
  expect(stored.photoDataUrl).toBeUndefined();
});

it('prefills the optional display name and walks exactly three steps without scanning SSH', async () => {
  const discoverLocalHosts = vi.fn();
  vi.stubGlobal('electronAPI', { ssh: { discoverLocalHosts } });
  const { container } = await act(async () =>
    render(<OnboardingWizard mode="live" onClose={vi.fn()} />)
  );
  const displayName = screen.getByLabelText<HTMLInputElement>('你的称呼（可选）');
  expect(displayName.value).toBe('Avery');
  fireEvent.change(displayName, { target: { value: '' } });
  function expectStep(index: number) {
    const dots = Array.from(container.querySelectorAll('.onboarding-step-dot'));
    expect(dots).toHaveLength(3);
    expect(dots.findIndex((dot) => dot.getAttribute('data-active') === 'true')).toBe(index);
    expect(screen.getByRole('group', { name: `第 ${index + 1} 步，共 3 步` })).toBeTruthy();
  }
  expectStep(0);
  fireEvent.click(screen.getByRole('button', { name: '下一步' }));
  expectStep(1);
  fireEvent.click(screen.getByRole('button', { name: '返回' }));
  expectStep(0);
  fireEvent.click(screen.getByRole('button', { name: '下一步' }));
  fireEvent.click(screen.getByRole('button', { name: '先体验界面，稍后配置' }));
  expectStep(2);
  expect(discoverLocalHosts).not.toHaveBeenCalled();
});

it.each([
  [
    'zh',
    '看本地示例',
    '收起本地示例',
    '示例已提前写好，无需密钥。不会读取文件、连接模型或发送消息。',
  ],
  [
    'en',
    'See a local example',
    'Hide the local example',
    'This example was written in advance. It needs no key, reads no files and sends nothing.',
  ],
] as const)(
  'offers the offline local example on the first screen in %s, expandable and collapsible',
  async (language, open, close, notice) => {
    useAppStore.getState().updateSettings({ language });
    const { container } = await act(async () =>
      render(<OnboardingWizard mode="preview" onClose={vi.fn()} />)
    );
    const toggle = within(container.querySelector('.onboarding-step') as HTMLElement).getByRole(
      'button',
      { name: open }
    );
    expect(screen.queryByText(notice)).toBeNull();
    fireEvent.click(toggle);
    const closeButton = screen.getByRole('button', { name: close });
    expect(closeButton.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText(notice)).toBeTruthy();
    expect(screen.getAllByText(language === 'zh' ? '待确认' : 'Needs confirmation')).toHaveLength(
      2
    );
    fireEvent.click(closeButton);
    expect(screen.getByRole('button', { name: open }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText(notice)).toBeNull();
  }
);

it.each([
  ['zh', '仅填入草稿，未开启 · 再点一次可取消'],
  ['en', 'Fills a draft only — not enabled · Click again to cancel'],
] as const)(
  'marks a chosen starter routine as a draft only and lets it be cancelled (%s)',
  async (language, draftNotice) => {
    useAppStore.getState().updateSettings({ language });
    await act(async () => render(<OnboardingWizard mode="preview" onClose={vi.fn()} />));
    fireEvent.click(screen.getByRole('button', { name: language === 'zh' ? '下一步' : 'Next' }));
    fireEvent.click(
      screen.getByRole('button', {
        name: language === 'zh' ? '先体验界面，稍后配置' : 'Explore first, configure later',
      })
    );
    const first = screen
      .getAllByRole('button')
      .find((button) => button.classList.contains('onboarding-routine'));
    expect(first).toBeTruthy();
    fireEvent.click(first!);
    expect(first!.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText(draftNotice)).toBeTruthy();
    fireEvent.click(first!);
    expect(first!.getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByText(draftNotice)).toBeNull();
  }
);

interface DiscoveredModelStub {
  id: string;
  name?: string;
  warning?: string | null;
}

interface MigrationSourceStub {
  id: string;
  label: string;
  detected: boolean;
  configCount: number;
  historyFileCount: number;
  memoryCount: number;
  skillCount: number;
  redactedSecretCount: number;
}

function stubOnboardingApi() {
  const diagnose = vi.fn(
    async (input: {
      providerId: string;
      providerType: string;
      apiKey: string;
      baseUrl: string;
    }): Promise<{ ok: boolean; error?: string; models?: DiscoveredModelStub[] }> => {
      void input;
      return {
        ok: true,
        models: [{ id: 'gpt-4o-mini' }, { id: 'gpt-4o', warning: '该模型价格较高' }],
      };
    }
  );
  const setModel = vi.fn(
    async (input: {
      profile: string | null;
      scope: string;
      provider: string;
      model: string;
      confirmExpensiveModel?: boolean;
    }): Promise<{ confirmationRequired: boolean; confirmationMessage: string | null }> => {
      void input;
      return { confirmationRequired: false, confirmationMessage: null };
    }
  );
  const saveModelProviderKey = vi.fn(async (input: { provider: string; apiKey: string }) => {
    void input;
  });
  const scan = vi.fn(async (): Promise<MigrationSourceStub[]> => []);
  const migrate = vi.fn(
    async (input: {
      sourceIds?: string[];
      categories?: string[];
    }): Promise<{
      imported: number;
      duplicates: number;
      memoriesDistilled: number;
      redactedSecretCount: number;
    }> => {
      void input;
      return { imported: 2, duplicates: 0, memoriesDistilled: 1, redactedSecretCount: 0 };
    }
  );
  const api = {
    oriaCoreInitialization: {
      status: vi.fn(async () => ({ initialized: true, sourceAvailable: false })),
    },
    oriaCore: {
      listModelOptions: vi.fn(async () => ({ providers: [] })),
      saveModelProviderKey,
      setModel,
      upsertCustomModelProvider: vi.fn(async () => ({ slug: 'custom-provider' })),
    },
    modelSettings: { diagnoseProviderDraft: diagnose },
    workspaceMigration: { scan, import: migrate },
  };
  vi.stubGlobal('electronAPI', api);
  return { api, diagnose, setModel, saveModelProviderKey, scan, migrate };
}

async function openModelStep(onClose = vi.fn()) {
  await act(async () => {
    render(<OnboardingWizard mode="live" onClose={onClose} />);
  });
  fireEvent.click(screen.getByRole('button', { name: '下一步' }));
  fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'sk-test' } });
  return onClose;
}

it('lists the models the provider actually returns and lets the user switch between them', async () => {
  const { diagnose, setModel } = stubOnboardingApi();
  await openModelStep();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '连接并继续' }));
  });
  expect(diagnose).toHaveBeenCalledTimes(1);
  // Nothing is picked on the user's behalf.
  expect(screen.getByText('请先选择一个模型。')).toBeTruthy();
  const group = screen.getByRole('group', { name: '可用模型' });
  const options = within(group).getAllByRole('button');
  expect(options).toHaveLength(2);
  expect(setModel).not.toHaveBeenCalled();

  // The provider's own notice has to be read before connecting.
  await act(async () => {
    fireEvent.click(options[1]);
  });
  expect(options[1].getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByText('该模型价格较高')).toBeTruthy();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '连接并继续' }));
  });
  expect(screen.getByText('请先确认已阅读该模型的提醒。')).toBeTruthy();
  expect(screen.queryByRole('button', { name: '进入工作台' })).toBeNull();

  await act(async () => {
    fireEvent.click(screen.getByRole('checkbox', { name: '我已阅读这条提醒' }));
  });
  await act(async () => {
    fireEvent.click(options[0]);
  });
  expect(options[0].getAttribute('aria-pressed')).toBe('true');
  expect(options[1].getAttribute('aria-pressed')).toBe('false');
  expect(screen.queryByRole('checkbox', { name: '我已阅读这条提醒' })).toBeNull();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '连接并继续' }));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '进入工作台' }));
  });
  expect(setModel).not.toHaveBeenCalled();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '保存密钥' })));
  expect(setModel).toHaveBeenCalledTimes(1);
  expect(setModel.mock.calls[0][0]).toMatchObject({
    provider: 'openai',
    model: 'gpt-4o-mini',
    scope: 'profile',
  });
  expect(setModel.mock.calls[0][0].confirmExpensiveModel).toBeUndefined();
});

it('keeps the latest candidate when the earlier connection check finishes late', async () => {
  const { diagnose, setModel, saveModelProviderKey } = stubOnboardingApi();
  await openModelStep();
  const connect = screen.getByRole('button', { name: '连接并继续' });
  await act(async () => fireEvent.click(connect));
  const group = screen.getByRole('group', { name: '可用模型' });
  const [first, second] = within(group).getAllByRole('button');
  fireEvent.click(first);
  let finish!: (result: Awaited<ReturnType<typeof diagnose>>) => void;
  diagnose.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  fireEvent.click(connect);
  fireEvent.click(second);
  expect(second.getAttribute('aria-pressed')).toBe('true');
  await act(async () => finish({ ok: true, models: [{ id: 'gpt-4o-mini' }] }));
  expect(screen.queryByRole('button', { name: '进入工作台' })).toBeNull();
  expect(screen.getByText('该模型价格较高')).toBeTruthy();
  fireEvent.click(screen.getByRole('checkbox', { name: '我已阅读这条提醒' }));
  await act(async () => fireEvent.click(connect));
  expect(screen.getByText(/使用模型 gpt-4o。/)).toBeTruthy();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '进入工作台' })));
  expect(saveModelProviderKey).not.toHaveBeenCalled();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '保存密钥' })));
  expect(setModel).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ model: 'gpt-4o' }));
});

it('asks for a new acknowledgement if the selected model warning changes during a probe', async () => {
  const { diagnose, setModel } = stubOnboardingApi();
  await openModelStep();
  const connect = screen.getByRole('button', { name: '连接并继续' });
  await act(async () => fireEvent.click(connect));
  fireEvent.click(
    within(screen.getByRole('group', { name: '可用模型' })).getAllByRole('button')[1]
  );
  fireEvent.click(screen.getByRole('checkbox', { name: '我已阅读这条提醒' }));
  diagnose.mockResolvedValueOnce({ ok: true, models: [{ id: 'gpt-4o', warning: '新提醒' }] });
  await act(async () => fireEvent.click(connect));
  expect(screen.getByText('新提醒')).toBeTruthy();
  expect(
    (screen.getByRole('checkbox', { name: '我已阅读这条提醒' }) as HTMLInputElement).checked
  ).toBe(false);
  expect(screen.queryByRole('button', { name: '进入工作台' })).toBeNull();
  expect(setModel).not.toHaveBeenCalled();
});

it('asks before saving the key, then never answers the kernel reminder for the user', async () => {
  const { setModel, saveModelProviderKey } = stubOnboardingApi();
  setModel.mockResolvedValue({
    confirmationRequired: true,
    confirmationMessage: '该模型价格较高',
  });
  const onClose = await openModelStep();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '连接并继续' }));
  });
  const group = screen.getByRole('group', { name: '可用模型' });
  await act(async () => {
    fireEvent.click(within(group).getAllByRole('button')[0]);
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '连接并继续' }));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '进入工作台' }));
  });

  // No credential write happens before its own separate consent.
  expect(saveModelProviderKey).not.toHaveBeenCalled();
  expect(setModel).not.toHaveBeenCalled();
  expect(screen.getByText('保存这个 API Key？')).toBeTruthy();
  expect(screen.getByText(/这可能替换已有密钥/)).toBeTruthy();

  // Declining writes nothing and leaves the finish action available again.
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '先不保存' }));
  });
  expect(saveModelProviderKey).not.toHaveBeenCalled();
  expect(setModel).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '进入工作台' }));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '保存密钥' }));
  });
  // Saving the key only stores the credential: nothing is enabled until the
  // kernel reminder is answered, and finish is not replayed behind the user.
  expect(saveModelProviderKey).toHaveBeenCalledTimes(1);
  expect(saveModelProviderKey.mock.calls[0][0]).toMatchObject({
    provider: 'openai',
    apiKey: 'sk-test',
  });
  expect(screen.getByText(/API Key 已保存到 openai，但模型尚未启用。/)).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
  expect(setModel).toHaveBeenCalledTimes(1);
  expect(setModel.mock.calls[0][0]).toMatchObject({
    provider: 'openai',
    model: 'gpt-4o-mini',
  });
  expect(setModel.mock.calls[0][0].confirmExpensiveModel).toBeUndefined();
  // Nothing answers the kernel reminder on the user's behalf.
  expect(screen.getByText('该模型价格较高')).toBeTruthy();
  expect(screen.getByText(/取消后不会启用这个模型/)).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();

  // Cancelling the kernel reminder enables nothing and never overwrites the key.
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '取消，换一个模型' }));
  });
  expect(setModel).toHaveBeenCalledTimes(1);
  expect(saveModelProviderKey).toHaveBeenCalledTimes(1);
  expect(onClose).not.toHaveBeenCalled();

  // Retrying asks the kernel again; the already stored key is not written twice.
  await act(async () => fireEvent.click(screen.getByRole('button', { name: '连接并继续' })));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '进入工作台' }));
  });
  expect(screen.getByText('该模型价格较高')).toBeTruthy();
  expect(setModel).toHaveBeenCalledTimes(2);
  expect(setModel.mock.calls[1][0].confirmExpensiveModel).toBeUndefined();
  expect(saveModelProviderKey).toHaveBeenCalledTimes(1);

  setModel.mockResolvedValueOnce({ confirmationRequired: false, confirmationMessage: null });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '我已了解，使用该模型' }));
  });
  expect(setModel).toHaveBeenCalledTimes(3);
  expect(setModel.mock.calls[2][0].confirmExpensiveModel).toBe(true);
  expect(onClose).toHaveBeenCalledOnce();
});

it('stores the key once after consent and asks again when the provider or credential changes', async () => {
  const { setModel, saveModelProviderKey, diagnose } = stubOnboardingApi();
  await openModelStep();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '连接并继续' }));
  });
  const group = screen.getByRole('group', { name: '可用模型' });
  await act(async () => {
    fireEvent.click(within(group).getAllByRole('button')[0]);
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '连接并继续' }));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '进入工作台' }));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '保存密钥' }));
  });
  expect(saveModelProviderKey).toHaveBeenCalledTimes(1);
  expect(setModel).toHaveBeenCalledTimes(1);
  expect(setModel.mock.calls[0][0].provider).toBe('openai');

  // A different provider is a new credential and needs its own consent.
  fireEvent.click(screen.getByRole('button', { name: '返回' }));
  fireEvent.click(screen.getByRole('button', { name: 'Anthropic 兼容' }));
  fireEvent.change(screen.getByLabelText('API Key'), { target: { value: 'sk-other' } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '连接并继续' }));
  });
  await act(async () => {
    fireEvent.click(
      within(screen.getByRole('group', { name: '可用模型' })).getAllByRole('button')[0]
    );
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '连接并继续' }));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '进入工作台' }));
  });
  expect(screen.getByText('保存这个 API Key？')).toBeTruthy();
  expect(saveModelProviderKey).toHaveBeenCalledTimes(1);
  expect(diagnose).toHaveBeenCalledTimes(4);
  expect(diagnose.mock.calls.at(-1)?.[0].apiKey).toBe('sk-other');
  expect(setModel).toHaveBeenCalledTimes(1);

  // A new provider needs its own consent.
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '保存密钥' }));
  });
  expect(saveModelProviderKey).toHaveBeenCalledTimes(2);
  expect(saveModelProviderKey.mock.calls[1][0]).toMatchObject({
    provider: 'anthropic',
    apiKey: 'sk-other',
  });
  expect(setModel).toHaveBeenCalledTimes(2);
  expect(setModel.mock.calls[1][0].provider).toBe('anthropic');
});

it('can skip saving entirely and still finish without writing or enabling anything', async () => {
  const { setModel, saveModelProviderKey } = stubOnboardingApi();
  const onClose = await openModelStep();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '连接并继续' }));
  });
  await act(async () => {
    fireEvent.click(
      within(screen.getByRole('group', { name: '可用模型' })).getAllByRole('button')[0]
    );
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '连接并继续' }));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '进入工作台' }));
  });
  expect(screen.getByText('保存这个 API Key？')).toBeTruthy();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '先不保存' }));
  });
  expect(saveModelProviderKey).not.toHaveBeenCalled();
  expect(setModel).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '进入工作台' }));
  });
  // Finishing again asks for consent again instead of saving behind the user.
  expect(screen.getByText('保存这个 API Key？')).toBeTruthy();
  expect(saveModelProviderKey).not.toHaveBeenCalled();
  expect(setModel).not.toHaveBeenCalled();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '先进入工作台，稍后配置' }));
  });
  expect(saveModelProviderKey).not.toHaveBeenCalled();
  expect(setModel).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalledOnce();
});

it('imports only the ticked source and category, and cancelling imports nothing', async () => {
  const { scan, migrate } = stubOnboardingApi();
  scan.mockResolvedValue([
    {
      id: 'codex',
      label: 'Codex CLI',
      detected: true,
      configCount: 1,
      historyFileCount: 4,
      memoryCount: 2,
      skillCount: 3,
      redactedSecretCount: 0,
    },
    {
      id: 'claude-code',
      label: 'Claude Code',
      detected: true,
      configCount: 2,
      historyFileCount: 8,
      memoryCount: 1,
      skillCount: 0,
      redactedSecretCount: 0,
    },
  ]);
  await openModelStep();

  // Nothing is imported before the user ticks something.
  expect(migrate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '选择要带入的资料' }));
  expect((screen.getByRole('button', { name: '导入所选内容' }) as HTMLButtonElement).disabled).toBe(
    true
  );

  // Cancelling imports nothing and leaves nothing ticked.
  fireEvent.click(screen.getByRole('button', { name: '取消，不导入' }));
  expect(migrate).not.toHaveBeenCalled();
  expect(screen.queryByRole('group', { name: '来源' })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: '选择要带入的资料' }));
  const sources = screen.getByRole('group', { name: '来源' });
  const categoryGroup = screen.getByRole('group', { name: '资料类别' });
  expect(within(sources).getAllByRole('checkbox')).toHaveLength(2);
  fireEvent.click(within(sources).getByRole('checkbox', { name: /Codex CLI/ }));
  fireEvent.click(within(categoryGroup).getByRole('checkbox', { name: /记忆/ }));
  expect((screen.getByRole('button', { name: '导入所选内容' }) as HTMLButtonElement).disabled).toBe(
    false
  );

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '导入所选内容' }));
  });
  expect(migrate).toHaveBeenCalledTimes(1);
  expect(migrate).toHaveBeenCalledWith({ sourceIds: ['codex'], categories: ['memories'] });
  expect(screen.getByText('已导入 2 项，提炼记忆 1 条。')).toBeTruthy();
});

it('keeps the ticked selection when an import fails', async () => {
  const { scan, migrate } = stubOnboardingApi();
  scan.mockResolvedValue([
    {
      id: 'codex',
      label: 'Codex CLI',
      detected: true,
      configCount: 1,
      historyFileCount: 4,
      memoryCount: 2,
      skillCount: 3,
      redactedSecretCount: 0,
    },
  ]);
  migrate.mockRejectedValue(new Error('disk full'));
  await openModelStep();

  fireEvent.click(screen.getByRole('button', { name: '选择要带入的资料' }));
  fireEvent.click(
    within(screen.getByRole('group', { name: '来源' })).getByRole('checkbox', {
      name: /Codex CLI/,
    })
  );
  fireEvent.click(
    within(screen.getByRole('group', { name: '资料类别' })).getByRole('checkbox', {
      name: /配置/,
    })
  );
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '导入所选内容' }));
  });

  expect(screen.getByText('导入未完成，请重试。')).toBeTruthy();
  const ticked = within(screen.getByRole('group', { name: '来源' })).getByRole('checkbox', {
    name: /Codex CLI/,
  }) as HTMLInputElement;
  expect(ticked.checked).toBe(true);
  expect((screen.getByRole('button', { name: '导入所选内容' }) as HTMLButtonElement).disabled).toBe(
    false
  );
});

it('keeps the typed key and stays on the model step when the provider check fails', async () => {
  const { diagnose, setModel } = stubOnboardingApi();
  diagnose.mockResolvedValue({ ok: false, error: '401 unauthorized' });
  await openModelStep();

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '连接并继续' }));
  });
  expect(screen.getByText('请检查 API Key 和服务商权限。')).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>('API Key').value).toBe('sk-test');
  expect(screen.queryByRole('button', { name: '进入工作台' })).toBeNull();
  expect(setModel).not.toHaveBeenCalled();
});
