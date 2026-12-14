import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode, useRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BotInfoDrawer } from '../../src/modules/bot-shell/components/BotInfoDrawer';
import type { BotShellController } from '../../src/modules/bot-shell/hooks/useBotShell';
import type {
  BotCardView,
  BotInfoTab,
  BotLanguage,
  BotModelState,
} from '../../src/modules/bot-shell/model/types';

type Hermes = ElectronAPI['oriaCore'];
type Description = Awaited<ReturnType<Hermes['describeProfile']>>;
type ConfigureResult = Awaited<ReturnType<Hermes['configureProfile']>>;

const bot = (profile: string | null = 'alpha'): BotCardView => ({
  id: profile ?? 'default',
  profile,
  displayName: profile ?? 'Default',
  subtitle: '',
  updatedAt: null,
  running: false,
  linkedSessionCount: 0,
  linkedRoutineCount: 0,
  kind: 'direct',
});
const snapshot = (name = 'alpha'): Description => ({
  name,
  description: `${name} description`,
  soul: `# ${name} soul`,
  model: { provider: 'local', default: 'profile-model' },
  skills: [
    { name: 'writing', enabled: true },
    { name: 'research', enabled: false },
  ],
  toolsets: [
    { name: 'terminal', enabled: true },
    { name: 'web', enabled: false },
  ],
  toolsetsPinned: true,
  mcpServers: [
    { name: 'search', enabled: true, transport: 'http' },
    { name: 'docs', enabled: false, transport: 'stdio' },
  ],
});
const modelState: BotModelState = {
  catalog: {
    profile: 'alpha',
    current: { provider: 'local', model: 'session-model' },
    providers: [
      {
        slug: 'local',
        name: 'Local',
        available: true,
        models: [
          { provider: 'local', model: 'profile-model', name: 'Profile model' },
          { provider: 'local', model: 'other', name: 'Other model' },
        ],
      },
    ],
  } as BotModelState['catalog'],
  selection: { provider: 'local', model: 'session-model' },
  loading: false,
  saving: false,
  error: null,
  feedback: null,
  confirmation: null,
};
function controller(selectedBot: BotCardView = bot()) {
  return {
    selectedBot,
    running: false,
    drawerTab: 'settings',
    setDrawerTab: vi.fn(),
    info: { loading: false, memory: null, memories: null, routines: null, errors: {} },
    thread: { messages: [] },
    archives: [],
    modelState,
    updateBotAppearance: vi.fn(),
    randomizeBotAppearance: vi.fn(),
    setBotModel: vi.fn(async () => true),
    deleteBot: vi.fn(async () => true),
  } as unknown as BotShellController & { deleteBot: ReturnType<typeof vi.fn> };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: Error) => void;
  const promise = new Promise<T>((pass, fail) => {
    resolve = pass;
    reject = fail;
  });
  return { promise, resolve, reject };
}
let describeProfile: ReturnType<typeof vi.fn<Hermes['describeProfile']>>;
let configureProfile: ReturnType<typeof vi.fn<Hermes['configureProfile']>>;
beforeEach(() => {
  window.localStorage.removeItem('new-cc-bot-backend:v1');
  window.localStorage.removeItem('new-cc-bot-cli-permission-postures:v1');
  window.localStorage.removeItem('oria:bot-permission-policy:v1');
  describeProfile = vi.fn(async ({ profile }) => snapshot(profile ?? 'default'));
  configureProfile = vi.fn(async () => ({
    ok: true,
    applied: {
      description: true,
      soul: true,
      model: true,
      skills: true,
      toolsets: true,
      mcp_servers: true,
    },
  }));
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      oriaCoreRuntime: { describeProfile, configureProfile },
      oriaCore: { describeProfile: vi.fn(() => Promise.reject(new Error('Wrong bridge'))) },
    },
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.removeItem('new-cc-bot-backend:v1');
  window.localStorage.removeItem('new-cc-bot-cli-permission-postures:v1');
  window.localStorage.removeItem('oria:bot-permission-policy:v1');
});
function panel(c = controller()) {
  return render(<BotInfoDrawer language="en" controller={c} onClose={vi.fn()} />);
}

function DrawerHarness({
  selectedBot = bot(),
  language = 'en',
}: {
  selectedBot?: BotCardView;
  language?: BotLanguage;
}) {
  const [drawerTab, setDrawerTab] = useState<BotInfoTab | null>('settings');
  const c = { ...controller(selectedBot), drawerTab, setDrawerTab };
  const navigationRef = useRef<((tab: BotInfoTab | null) => void) | null>(null);
  return (
    <>
      <button onClick={() => setDrawerTab((tab) => (tab ? null : 'settings'))}>
        Toggle inspector
      </button>
      <button onClick={() => navigationRef.current?.('tasks')}>
        {language === 'zh' ? '动态' : 'Activity'}
      </button>
      <button onClick={() => navigationRef.current?.('settings')}>Bot settings</button>
      <BotInfoDrawer
        language={language}
        controller={c}
        navigationRef={navigationRef}
        onClose={() => setDrawerTab(null)}
      />
    </>
  );
}

describe('Bot profile settings', () => {
  it('groups appearance, preferences and advanced capabilities in the simplified settings', async () => {
    const c = controller();
    panel(c);
    await screen.findByRole('textbox', { name: 'Persona' });
    const overview = document.querySelector('.bot-profile-settings')!;
    expect(
      Array.from(overview.querySelectorAll(':scope > section > h3'), (h) => h.textContent)
    ).toEqual([
      'Identity & instructions',
      'Model & thinking',
      'Capabilities',
      'Autonomy & permissions',
    ]);
    expect(overview.querySelector<HTMLDetailsElement>('.bot-profile-engine-section')?.open).toBe(
      false
    );
    fireEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    const appearance = screen.getByRole('dialog', { name: 'Appearance' });
    expect(within(appearance).getAllByRole('radio')).toHaveLength(9);
    const preview = within(appearance).getByRole('group', { name: 'Preview state' });
    expect(within(preview).getAllByRole('button')).toHaveLength(8);
    fireEvent.click(within(preview).getByRole('button', { name: 'Think' }));
    expect(
      within(preview).getByRole('button', { name: 'Think' }).getAttribute('aria-pressed')
    ).toBe('true');
    fireEvent.keyDown(appearance, { key: 'Escape' });
    fireEvent.click(screen.getByText('Interaction & Execution'));
    const permissions = screen.getByRole('region', { name: 'Autonomy & permissions' });
    expect(within(permissions).getByRole('switch', { name: /Show thinking/ })).toBeTruthy();
    expect(
      within(permissions).getByRole('switch', { name: /Enable Engineering Strict/ })
    ).toBeTruthy();
    expect(overview.querySelector<HTMLDetailsElement>('.bot-profile-capabilities')?.open).toBe(
      false
    );
    expect(screen.getByText('Memories · Managed in Memory Starmap')).toBeTruthy();
  });

  it('saves thinking effort independently of a persona draft and recovers from rejection', async () => {
    describeProfile.mockResolvedValue({ ...snapshot(), reasoningEffort: 'medium' });
    const c = controller();
    const catalog = modelState.catalog!;
    c.modelState = {
      ...modelState,
      catalog: {
        ...catalog,
        providers: catalog.providers.map((provider) => ({
          ...provider,
          models: provider.models.map((model) => ({
            ...model,
            reasoningEfforts: ['none', 'medium', 'high'],
          })),
        })),
      },
    };
    panel(c);
    const persona = await screen.findByRole('textbox', { name: 'Persona' });
    fireEvent.change(persona, { target: { value: 'Keep this draft' } });
    const trigger = screen.getByRole('button', {
      name: 'Default thinking effort (new conversations)',
    });
    fireEvent.click(trigger);
    const high = screen.getByRole('radio', { name: 'High' });
    const response = deferred<ConfigureResult>();
    configureProfile.mockReturnValueOnce(response.promise);
    fireEvent.click(high);
    expect(high.getAttribute('aria-checked')).toBe('true');
    expect(configureProfile).toHaveBeenCalledExactlyOnceWith({
      profile: 'alpha',
      reasoningEffort: 'high',
    });
    await act(async () => response.resolve({ ok: false, applied: {} }));
    expect(screen.getByRole('alert').textContent).toContain('not saved');
    expect(screen.getByRole('radio', { name: 'Medium' }).getAttribute('aria-checked')).toBe('true');
    configureProfile.mockResolvedValueOnce({ ok: true, applied: { reasoning: true } });
    fireEvent.click(high);
    await waitFor(() => expect(trigger.textContent).toBe('High'));
    fireEvent.keyDown(high, { key: 'Escape' });
    expect(persona).toHaveProperty('value', 'Keep this draft');
    expect(screen.getByRole('button', { name: 'Save profile' })).toHaveProperty('disabled', false);
  });

  it('opens the missing-model fix and removes it after the selected profile is saved', async () => {
    describeProfile.mockResolvedValue({ ...snapshot(), model: { provider: 'local', default: '' } });
    panel();
    const attention = await screen.findByRole('region', { name: 'Needs attention' });
    fireEvent.click(within(attention).getByRole('button', { name: 'Choose a model' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Other model' }));
    await waitFor(() => expect(document.querySelector('.bot-attention')).toBeNull());
    expect(configureProfile).toHaveBeenCalledExactlyOnceWith({
      profile: 'alpha',
      provider: 'local',
      model: 'other',
    });
  });

  it('loads environment names and limits only when Advanced is expanded for this profile', async () => {
    const getWorkspaceConfig = vi.fn().mockResolvedValue({
      values: { terminalCwd: '/work/alpha', envPassthrough: ['PROJECT_ID'] },
    });
    const getAdvancedConfig = vi
      .fn()
      .mockResolvedValue({ values: { agentMaxTurns: 12, agentApiMaxRetries: 2 } });
    Object.assign(window.electronAPI.oriaCoreRuntime!, { getWorkspaceConfig, getAdvancedConfig });
    panel();
    await screen.findByRole('textbox', { name: 'Persona' });
    expect(getWorkspaceConfig).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Advanced settings'));
    expect(await screen.findByText('PROJECT_ID')).toBeTruthy();
    expect(screen.getByText('/work/alpha')).toBeTruthy();
    expect(screen.getByText('12')).toBeTruthy();
    expect(getAdvancedConfig).toHaveBeenCalledExactlyOnceWith({ profile: 'alpha' });
    expect(getWorkspaceConfig).toHaveBeenCalledExactlyOnceWith({ profile: 'alpha' });
  });

  it('renders the simplified sections in Chinese', async () => {
    render(<BotInfoDrawer language="zh" controller={controller()} onClose={vi.fn()} />);
    await screen.findByRole('textbox', { name: '人格设定' });
    fireEvent.click(screen.getByRole('button', { name: '形象' }));
    const appearance = screen.getByRole('dialog', { name: '形象' });
    expect(within(appearance).getAllByRole('radio')).toHaveLength(9);
    expect(within(appearance).getByRole('group', { name: '预览状态' })).toBeTruthy();
    fireEvent.keyDown(appearance, { key: 'Escape' });
    fireEvent.click(screen.getByText('交互与执行偏好'));
    const preferences = screen.getByRole('region', { name: '自主与权限' });
    expect(
      within(preferences).getByRole('switch', { name: '在对话中显示思考与工具过程' })
    ).toBeTruthy();
    expect(within(preferences).getByRole('switch', { name: '启用工程严格模式' })).toBeTruthy();
    expect(document.querySelector<HTMLDetailsElement>('.bot-profile-capabilities')?.open).toBe(
      false
    );
  });

  it('persists strict mode for the selected Bot across reopening and allows disabling it', async () => {
    const name = 'Enable Engineering Strict Mode';
    const view = panel();
    await screen.findByRole('textbox', { name: 'Persona' });
    expect(screen.getByRole('switch', { name })).toHaveProperty('checked', false);
    fireEvent.click(screen.getByRole('switch', { name }));
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await screen.findByText('Profile saved.');
    view.unmount();

    const other = panel(controller(bot('beta')));
    expect(screen.getByRole('switch', { name })).toHaveProperty('checked', false);
    other.unmount();

    const reopened = panel();
    await screen.findByRole('textbox', { name: 'Persona' });
    expect(screen.getByRole('switch', { name })).toHaveProperty('checked', true);
    fireEvent.click(screen.getByRole('switch', { name }));
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await screen.findByText('Profile saved.');
    reopened.unmount();
    panel();
    await screen.findByRole('textbox', { name: 'Persona' });
    expect(screen.getByRole('switch', { name })).toHaveProperty('checked', false);
  });

  it('saves and reloads a per-Bot autonomous permission posture', async () => {
    const view = panel();
    await screen.findByRole('textbox', { name: 'Persona' });
    fireEvent.change(screen.getByRole('combobox', { name: 'Execution Engine' }), {
      target: { value: 'codex-cli' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Working directory' }), {
      target: { value: '/home/tester/project' },
    });
    const permissions = () => screen.getByRole('button', { name: 'Permissions' });
    const choose = (name: string) => {
      fireEvent.click(permissions());
      fireEvent.click(screen.getByRole('radio', { name }));
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    };
    expect(permissions().textContent).toBe('Autonomous (Default)');
    choose('Supervised');
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await screen.findByText('Profile saved.');
    view.unmount();
    const other = panel(controller(bot('beta')));
    expect(permissions().textContent).toBe('Autonomous (Default)');
    other.unmount();
    const reopened = panel();
    await screen.findByRole('textbox', { name: 'Persona' });
    expect(permissions().textContent).toBe('Supervised');
    expect(screen.getByRole('combobox', { name: 'Execution Engine' })).toHaveProperty(
      'value',
      'codex-cli'
    );
    expect(screen.getByRole('textbox', { name: 'Working directory' })).toHaveProperty(
      'value',
      '/home/tester/project'
    );
    // Permission changes apply immediately, independently of the backend draft.
    choose('Autonomous (Default)');
    reopened.unmount();
    panel();
    await screen.findByRole('textbox', { name: 'Persona' });
    expect(permissions().textContent).toBe('Autonomous (Default)');
    expect(screen.getByText('ID · alpha')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Bot ID' })).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveProperty('required', false);
  });

  it.each([
    ['en', 'codex-cli', 'CLI execution settings', 'OpenAI CLI', '/repo', 'read-only', 'Read-Only'],
    [
      'zh',
      'claude-code',
      'CLI 执行设置',
      'Claude Code',
      undefined,
      'workspace-write',
      '工作区写入',
    ],
  ] as const)(
    'shows effective CLI settings without Hermes model controls in %s',
    async (language, engine, label, engineName, cwd, permissionMode, permissionLabel) => {
      window.localStorage.setItem(
        'new-cc-bot-backend:v1',
        JSON.stringify({
          alpha: { engine, cwd, permissionMode },
        })
      );
      const c = controller();
      c.activeSessionId = 'cli-bot:alpha';
      render(<BotInfoDrawer language={language} controller={c} onClose={vi.fn()} />);
      const settings = await screen.findByRole('region', { name: label });
      expect(within(settings).getByText(engineName)).toBeTruthy();
      expect(within(settings).getByText(cwd ?? '默认目录')).toBeTruthy();
      const permission = screen.getByRole('combobox', {
        name: language === 'zh' ? '权限模式' : 'Permission mode',
      });
      expect(
        within(permission).getByRole('option', { name: permissionLabel, selected: true })
      ).toHaveProperty('value', permissionMode);
      expect(screen.queryByRole('combobox', { name: /Model|模型/ })).toBeNull();
      expect(screen.queryByText(language === 'zh' ? '专属模型' : 'Exclusive model')).toBeNull();
      expect(c.setBotModel).not.toHaveBeenCalled();
      expect(configureProfile).not.toHaveBeenCalled();
    }
  );

  it.each([
    [
      'en',
      'Persona',
      'Execution Engine',
      'Save profile',
      'Cancel',
      'Execution engine settings could not be saved. Please try again.',
      'Profile saved.',
    ],
    [
      'zh',
      '人格设定',
      '执行引擎',
      '保存资料',
      '取消',
      '执行引擎设置保存失败，请重试。',
      '资料已保存。',
    ],
  ] as const)(
    'keeps failed backend writes dirty and retries without repeating saved profile changes in %s',
    async (language, descriptionLabel, engineLabel, saveLabel, cancelLabel, error, saved) => {
      const onClose = vi.fn();
      render(<BotInfoDrawer language={language} controller={controller()} onClose={onClose} />);
      fireEvent.change(await screen.findByRole('textbox', { name: descriptionLabel }), {
        target: { value: 'Saved description' },
      });
      fireEvent.change(screen.getByRole('combobox', { name: engineLabel }), {
        target: { value: 'codex-cli' },
      });
      vi.spyOn(Object.getPrototypeOf(window.localStorage), 'setItem').mockImplementationOnce(() => {
        throw new DOMException('Storage is full', 'QuotaExceededError');
      });
      fireEvent.click(screen.getByRole('button', { name: saveLabel }));
      expect(await screen.findByRole('alert')).toHaveProperty('textContent', error);
      expect(screen.queryByText(saved)).toBeNull();
      expect(window.localStorage.getItem('new-cc-bot-backend:v1')).toBeNull();
      expect(screen.getByRole('combobox', { name: engineLabel })).toHaveProperty(
        'value',
        'codex-cli'
      );
      expect(screen.getByRole('button', { name: saveLabel })).toHaveProperty('disabled', false);
      fireEvent.keyDown(screen.getByRole('complementary'), { key: 'Escape' });
      expect(onClose).not.toHaveBeenCalled();
      fireEvent.click(
        within(screen.getByRole('alertdialog')).getByRole('button', { name: cancelLabel })
      );
      fireEvent.click(screen.getByRole('button', { name: saveLabel }));
      await screen.findByText(saved);
      expect(JSON.parse(window.localStorage.getItem('new-cc-bot-backend:v1')!)).toEqual({
        alpha: { engine: 'codex-cli', permissionMode: 'workspace-write' },
      });
      expect(configureProfile).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('alert')).toBeNull();
      fireEvent.keyDown(screen.getByRole('complementary'), { key: 'Escape' });
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(onClose).toHaveBeenCalledOnce();
    }
  );

  it.each([
    [
      'en',
      'controller',
      'Execution Engine',
      'Working directory',
      'Save profile',
      'Stop this Bot before changing its execution engine.',
    ],
    ['zh', 'bot', '执行引擎', '工作目录', '保存资料', '请先停止此智能体，再切换执行引擎。'],
  ] as const)(
    'locks engine changes for a running %s %s while allowing other backend settings',
    async (language, runningSource, engineLabel, cwdLabel, saveLabel, hint) => {
      window.localStorage.setItem(
        'new-cc-bot-backend:v1',
        JSON.stringify({
          alpha: { engine: 'codex-cli', cwd: '/old', permissionMode: 'workspace-write' },
        })
      );
      const c = controller({ ...bot(), running: runningSource === 'bot' });
      c.running = runningSource === 'controller';
      render(<BotInfoDrawer language={language} controller={c} onClose={vi.fn()} />);
      await screen.findByRole('textbox', { name: language === 'zh' ? '人格设定' : 'Persona' });
      const engine = screen.getByRole('combobox', { name: engineLabel });
      expect(engine).toHaveProperty('disabled', true);
      expect(screen.getByText(hint)).toBeTruthy();
      fireEvent.change(engine, { target: { value: 'claude-code' } });
      expect(engine).toHaveProperty('value', 'codex-cli');
      const cwd = screen.getByRole('textbox', { name: cwdLabel });
      expect(cwd).toHaveProperty('disabled', false);
      fireEvent.change(cwd, { target: { value: '/new' } });
      fireEvent.click(screen.getByRole('button', { name: saveLabel }));
      await screen.findByText(language === 'zh' ? '资料已保存。' : 'Profile saved.');
      expect(JSON.parse(window.localStorage.getItem('new-cc-bot-backend:v1')!)).toEqual({
        alpha: { engine: 'codex-cli', cwd: '/new', permissionMode: 'workspace-write' },
      });
    }
  );

  it('retains an engine draft until the Bot stops if it starts before saving', async () => {
    const c = controller();
    const view = panel(c);
    await screen.findByRole('textbox', { name: 'Persona' });
    fireEvent.change(screen.getByRole('combobox', { name: 'Execution Engine' }), {
      target: { value: 'codex-cli' },
    });
    view.rerender(
      <BotInfoDrawer language="en" controller={{ ...c, running: true }} onClose={vi.fn()} />
    );
    const save = screen.getByRole('button', { name: 'Save profile' });
    expect(save).toHaveProperty('disabled', true);
    fireEvent.click(save);
    expect(window.localStorage.getItem('new-cc-bot-backend:v1')).toBeNull();
    expect(configureProfile).not.toHaveBeenCalled();
    view.rerender(<BotInfoDrawer language="en" controller={c} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await screen.findByText('Profile saved.');
    expect(JSON.parse(window.localStorage.getItem('new-cc-bot-backend:v1')!)).toEqual({
      alpha: { engine: 'codex-cli', permissionMode: 'workspace-write' },
    });
  });

  it('does not switch engines if the Bot starts while profile changes are saving', async () => {
    const pending = deferred<ConfigureResult>();
    configureProfile.mockImplementationOnce(() => pending.promise);
    const c = controller();
    const view = panel(c);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Persona' }), {
      target: { value: 'Saved while starting' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Execution Engine' }), {
      target: { value: 'codex-cli' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    view.rerender(
      <BotInfoDrawer language="en" controller={{ ...c, running: true }} onClose={vi.fn()} />
    );
    await act(async () =>
      pending.resolve({ ok: true, applied: { description: true, soul: true } })
    );
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'Stop this Bot before changing its execution engine.'
    );
    expect(window.localStorage.getItem('new-cc-bot-backend:v1')).toBeNull();
    expect(screen.queryByText('Profile saved.')).toBeNull();
    view.rerender(<BotInfoDrawer language="en" controller={c} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await screen.findByText('Profile saved.');
    expect(configureProfile).toHaveBeenCalledTimes(1);
    expect(JSON.parse(window.localStorage.getItem('new-cc-bot-backend:v1')!)).toEqual({
      alpha: { engine: 'codex-cli', permissionMode: 'workspace-write' },
    });
  });

  it('keeps description and SOUL after cancelling navigation and discards both only after confirmation', async () => {
    render(<DrawerHarness />);
    const description = await screen.findByRole('textbox', { name: 'Persona' });
    fireEvent.change(description, { target: { value: 'Unsaved bio' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Persona' }), {
      target: { value: 'Unsaved soul' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Activity' }));
    let dialog = screen.getByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(description).toHaveProperty('value', 'Unsaved soul');
    expect(screen.getByRole('textbox', { name: 'Persona' })).toHaveProperty(
      'value',
      'Unsaved soul'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Activity' }));
    dialog = screen.getByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Discard changes' }));
    expect(screen.getByRole('region', { name: 'Activity' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Bot settings' }));
    expect(await screen.findByRole('textbox', { name: 'Persona' })).toHaveProperty(
      'value',
      '# alpha soul'
    );
    expect(screen.getByRole('textbox', { name: 'Persona' })).toHaveProperty(
      'value',
      '# alpha soul'
    );
    expect(configureProfile).not.toHaveBeenCalled();
  });

  it.each(['drawer Escape', 'field Escape', 'header switch'] as const)(
    'protects capability edits on %s and treats dialog dismissal as cancellation',
    async (path) => {
      render(<DrawerHarness />);
      await screen.findByRole('textbox', { name: 'Persona' });
      fireEvent.click(screen.getByText(/^Capabilities · Skills/));
      fireEvent.click(screen.getByRole('checkbox', { name: 'research' }));
      const leave = () => {
        if (path === 'drawer Escape')
          fireEvent.keyDown(screen.getByRole('complementary'), { key: 'Escape' });
        else if (path === 'field Escape')
          fireEvent.keyDown(screen.getByRole('checkbox', { name: 'research' }), { key: 'Escape' });
        else fireEvent.click(screen.getByRole('button', { name: 'Activity' }));
      };
      leave();
      expect(screen.getByRole('alertdialog')).toBeTruthy();
      fireEvent.keyDown(
        within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }),
        { key: 'Escape' }
      );
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(screen.getByRole('checkbox', { name: 'research' })).toHaveProperty('checked', true);
      leave();
      fireEvent.click(
        within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Discard changes' })
      );
      if (path === 'header switch') {
        fireEvent.click(screen.getByRole('button', { name: 'Bot settings' }));
      } else {
        expect(screen.queryByRole('complementary')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Toggle inspector' }));
      }
      await screen.findByRole('textbox', { name: 'Persona' });
      fireEvent.click(screen.getByText(/^Capabilities · Skills/));
      expect(screen.getByRole('checkbox', { name: 'research' })).toHaveProperty('checked', false);
    }
  );

  it('uses Chinese discard confirmation and leaves a clean saved profile without prompting', async () => {
    render(<DrawerHarness language="zh" />);
    const description = await screen.findByRole('textbox', { name: '人格设定' });
    fireEvent.change(description, { target: { value: '草稿' } });
    fireEvent.click(screen.getByRole('button', { name: '动态' }));
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByRole('button', { name: '放弃修改' })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }));
    fireEvent.click(screen.getByRole('button', { name: '保存资料' }));
    await screen.findByText('资料已保存。');
    fireEvent.keyDown(screen.getByRole('complementary'), { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryByRole('complementary')).toBeNull();
  });

  it('preserves drafts across external dismissal and profile replacement without leaking dirty state', async () => {
    const view = render(<DrawerHarness />);
    fireEvent.change(await screen.findByRole('textbox', { name: 'Persona' }), {
      target: { value: 'Alpha draft' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Toggle inspector' }));
    fireEvent.click(screen.getByRole('button', { name: 'Toggle inspector' }));
    expect(await screen.findByRole('textbox', { name: 'Persona' })).toHaveProperty(
      'value',
      'Alpha draft'
    );
    view.rerender(<DrawerHarness selectedBot={bot('beta')} />);
    expect(await screen.findByRole('textbox', { name: 'Persona' })).toHaveProperty(
      'value',
      '# beta soul'
    );
    fireEvent.keyDown(screen.getByRole('complementary'), { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Toggle inspector' }));
    view.rerender(<DrawerHarness selectedBot={bot()} />);
    expect(await screen.findByRole('textbox', { name: 'Persona' })).toHaveProperty(
      'value',
      'Alpha draft'
    );
    fireEvent.keyDown(screen.getByRole('complementary'), { key: 'Escape' });
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Discard changes' })
    );
  });

  it.each([false, true])(
    'updates dirty state when a detached form save completes; newer edits = %s',
    async (newerEdits) => {
      const pending = deferred<ConfigureResult>();
      configureProfile.mockImplementationOnce(() => pending.promise);
      render(<DrawerHarness />);
      fireEvent.change(await screen.findByRole('textbox', { name: 'Persona' }), {
        target: { value: 'Submitted draft' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
      fireEvent.click(screen.getByRole('button', { name: 'Toggle inspector' }));
      fireEvent.click(screen.getByRole('button', { name: 'Toggle inspector' }));
      expect(await screen.findByRole('textbox', { name: 'Persona' })).toHaveProperty(
        'value',
        'Submitted draft'
      );
      expect(screen.getByRole('button', { name: /Save profile|Saving…/ })).toHaveProperty(
        'disabled',
        true
      );
      if (newerEdits)
        fireEvent.change(screen.getByRole('textbox', { name: 'Persona' }), {
          target: { value: 'Newer draft' },
        });
      await act(async () =>
        pending.resolve({ ok: true, applied: { description: true, soul: true } })
      );
      fireEvent.keyDown(screen.getByRole('complementary'), { key: 'Escape' });
      if (newerEdits) {
        fireEvent.click(
          within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' })
        );
        expect(screen.getByRole('textbox', { name: 'Persona' })).toHaveProperty(
          'value',
          'Newer draft'
        );
        fireEvent.keyDown(screen.getByRole('complementary'), { key: 'Escape' });
        fireEvent.click(
          within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Discard changes' })
        );
      }
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(screen.queryByRole('complementary')).toBeNull();
    }
  );

  it('retains drafts after StrictMode subscription cleanup and a full drawer unmount', async () => {
    const view = render(
      <StrictMode>
        <DrawerHarness />
      </StrictMode>
    );
    fireEvent.change(await screen.findByRole('textbox', { name: 'Persona' }), {
      target: { value: 'Strict draft' },
    });
    view.unmount();
    render(
      <StrictMode>
        <DrawerHarness />
      </StrictMode>
    );
    expect(await screen.findByRole('textbox', { name: 'Persona' })).toHaveProperty(
      'value',
      'Strict draft'
    );
    fireEvent.keyDown(screen.getByRole('complementary'), { key: 'Escape' });
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Discard changes' })
    );
  });

  it.each([false, true])(
    'does not resurrect discarded edits after closing; save finishes before return = %s',
    async (beforeReturn) => {
      const pending = deferred<ConfigureResult>();
      configureProfile.mockImplementationOnce(() => pending.promise);
      render(<DrawerHarness />);
      const description = await screen.findByRole('textbox', { name: 'Persona' });
      fireEvent.change(description, { target: { value: 'Submitted draft' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
      fireEvent.change(description, { target: { value: 'Discard this newer edit' } });
      fireEvent.keyDown(screen.getByRole('complementary'), { key: 'Escape' });
      fireEvent.click(
        within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Discard changes' })
      );
      const finishSave = async () => {
        describeProfile.mockResolvedValue({ ...snapshot(), soul: 'Submitted draft' });
        await act(async () =>
          pending.resolve({ ok: true, applied: { description: true, soul: true } })
        );
      };
      if (beforeReturn) await finishSave();
      fireEvent.click(screen.getByRole('button', { name: 'Toggle inspector' }));
      if (!beforeReturn) await finishSave();
      expect(await screen.findByRole('textbox', { name: 'Persona' })).toHaveProperty(
        'value',
        'Submitted draft'
      );
      expect(screen.getByRole('button', { name: 'Save profile' })).toHaveProperty('disabled', true);
      fireEvent.keyDown(screen.getByRole('complementary'), { key: 'Escape' });
      expect(screen.queryByRole('alertdialog')).toBeNull();
    }
  );

  it('loads runtime profile settings and saves description and SOUL without changing the session model', async () => {
    const c = controller();
    panel(c);
    const description = await screen.findByRole('textbox', { name: 'Persona' });
    expect(describeProfile).toHaveBeenCalledWith({ profile: 'alpha' });
    expect((description as HTMLTextAreaElement).value).toBe('# alpha soul');
    expect(screen.getByRole('button', { name: 'Exclusive model' }).textContent).toBe(
      'Profile model'
    );
    fireEvent.change(description, { target: { value: 'New description' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Persona' }), {
      target: { value: '# New soul' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    expect(await screen.findByText('Profile saved.')).toBeTruthy();
    expect(configureProfile).toHaveBeenCalledWith({
      profile: 'alpha',
      description: 'alpha description',
      soul: '# New soul',
    });
    expect(c.setBotModel).not.toHaveBeenCalled();
  });

  it('keeps all capability options and sends the complete selection for the changed sections', async () => {
    panel();
    await screen.findByRole('textbox', { name: 'Persona' });
    fireEvent.click(screen.getByText(/^Capabilities · Skills/));
    fireEvent.click(screen.getByRole('checkbox', { name: 'writing' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'web' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /docs/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save capabilities' }));
    expect(await screen.findByText('Capabilities saved.')).toBeTruthy();
    expect(configureProfile).toHaveBeenCalledWith({
      profile: 'alpha',
      disabledSkills: ['writing', 'research'],
      enabledToolsets: ['terminal', 'web'],
      enabledMcpServers: ['search', 'docs'],
    });
    expect(screen.getByRole('checkbox', { name: 'writing' })).toHaveProperty('checked', false);
    expect(screen.getByRole('checkbox', { name: 'research' })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: /^search/ })).toBeTruthy();
  });

  it('preserves inherited toolsets when saving another capability section and supports restoring defaults', async () => {
    describeProfile.mockResolvedValueOnce({ ...snapshot(), toolsetsPinned: false });
    panel();
    await screen.findByRole('textbox', { name: 'Persona' });
    fireEvent.click(screen.getByText(/^Capabilities · Skills/));
    expect(screen.getByRole('checkbox', { name: 'Use default toolsets' })).toHaveProperty(
      'checked',
      true
    );
    fireEvent.click(screen.getByRole('checkbox', { name: 'research' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save capabilities' }));
    await screen.findByText('Capabilities saved.');
    expect(configureProfile).toHaveBeenLastCalledWith({ profile: 'alpha', disabledSkills: [] });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Use default toolsets' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save capabilities' }));
    await waitFor(() =>
      expect(configureProfile).toHaveBeenLastCalledWith({
        profile: 'alpha',
        enabledToolsets: ['terminal'],
      })
    );
    await screen.findByText('Capabilities saved.');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Use default toolsets' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save capabilities' }));
    await waitFor(() =>
      expect(configureProfile).toHaveBeenLastCalledWith({ profile: 'alpha', enabledToolsets: [] })
    );
  });

  it('uses configureProfile for an exclusive model and waits for expensive-model confirmation', async () => {
    const c = controller();
    configureProfile.mockResolvedValueOnce({
      ok: true,
      applied: {},
      confirmRequired: true,
      confirmMessage: 'Confirm model cost',
    });
    panel(c);
    await screen.findByRole('textbox', { name: 'Persona' });
    const select = screen.getByRole('button', { name: 'Exclusive model' });
    fireEvent.click(select);
    fireEvent.click(screen.getByRole('radio', { name: 'Other model' }));
    expect(await screen.findByText('Confirm model cost')).toBeTruthy();
    expect(select.textContent).toBe('Profile model');
    expect(screen.queryByText('Model updated.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await screen.findByText('Model updated.');
    expect(configureProfile).toHaveBeenLastCalledWith({
      profile: 'alpha',
      provider: 'local',
      model: 'other',
      confirmExpensiveModel: true,
    });
    expect(select.textContent).toBe('Other model');
    expect(c.setBotModel).not.toHaveBeenCalled();
  });

  it('does not report an empty custom toolset pin saved when Hermes interprets it as defaults', async () => {
    panel();
    await screen.findByRole('textbox', { name: 'Persona' });
    fireEvent.click(screen.getByText(/^Capabilities · Skills/));
    fireEvent.click(screen.getByRole('checkbox', { name: 'terminal' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save capabilities' }));
    await screen.findByText('Capabilities saved.');
    expect(configureProfile).toHaveBeenLastCalledWith({ profile: 'alpha', enabledToolsets: [] });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Use default toolsets' }));
    expect(screen.getByRole('button', { name: 'Save capabilities' })).toHaveProperty(
      'disabled',
      true
    );
    fireEvent.click(screen.getByRole('checkbox', { name: 'web' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save capabilities' }));
    await waitFor(() =>
      expect(configureProfile).toHaveBeenLastCalledWith({
        profile: 'alpha',
        enabledToolsets: ['web'],
      })
    );
  });

  it('retries a failed load and preserves editable drafts after a failed or partial save', async () => {
    describeProfile.mockRejectedValueOnce(new Error('Profile offline'));
    configureProfile.mockResolvedValueOnce({
      ok: false,
      applied: { description: true, soul: false },
    });
    panel();
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Profile offline');
    fireEvent.click(screen.getByRole('button', { name: 'Retry profile' }));
    const description = await screen.findByRole('textbox', { name: 'Persona' });
    fireEvent.change(description, { target: { value: 'Keep my draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    expect(await screen.findByText('Profile could not be saved. Please try again.')).toBeTruthy();
    expect(description).toHaveProperty('value', 'Keep my draft');
    expect(screen.queryByText('Profile saved.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    expect(await screen.findByText('Profile saved.')).toBeTruthy();
  });

  it('does not replace newer drafts or report them saved when an earlier save finishes', async () => {
    const pending = deferred<ConfigureResult>();
    configureProfile.mockImplementationOnce(() => pending.promise);
    panel();
    const description = await screen.findByRole('textbox', { name: 'Persona' });
    fireEvent.change(description, { target: { value: 'Submitted draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    fireEvent.change(description, { target: { value: 'Newer unsaved draft' } });
    await act(async () =>
      pending.resolve({ ok: true, applied: { description: true, soul: true } })
    );
    expect(description).toHaveProperty('value', 'Newer unsaved draft');
    expect(screen.queryByText('Profile saved.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Save profile' })).toHaveProperty('disabled', false);
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await screen.findByText('Profile saved.');
    expect(configureProfile).toHaveBeenLastCalledWith({
      profile: 'alpha',
      description: 'alpha description',
      soul: 'Newer unsaved draft',
    });
  });

  it('ignores descriptions and saves from a previous Bot after selection changes', async () => {
    const oldDescription = deferred<Description>();
    const oldSave = deferred<ConfigureResult>();
    describeProfile.mockImplementationOnce(() => oldDescription.promise);
    const a = controller();
    const view = panel(a);
    view.rerender(
      <BotInfoDrawer language="en" controller={controller(bot('beta'))} onClose={vi.fn()} />
    );
    const description = await screen.findByRole('textbox', { name: 'Persona' });
    expect(description).toHaveProperty('value', '# beta soul');
    await act(async () => oldDescription.resolve(snapshot('alpha')));
    expect(description).toHaveProperty('value', '# beta soul');
    configureProfile.mockImplementationOnce(() => oldSave.promise);
    fireEvent.change(description, { target: { value: 'Beta save' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    view.rerender(<BotInfoDrawer language="en" controller={a} onClose={vi.fn()} />);
    const alphaDescription = await screen.findByRole('textbox', { name: 'Persona' });
    await act(async () =>
      oldSave.resolve({ ok: true, applied: { description: true, soul: true } })
    );
    expect(alphaDescription).toHaveProperty('value', '# alpha soul');
    expect(screen.queryByText('Profile saved.')).toBeNull();
  });

  it('keeps deletion out of settings for every Bot type', async () => {
    const c = controller();
    const view = panel(c);
    await screen.findByRole('textbox', { name: 'Persona' });
    expect(screen.queryByRole('button', { name: 'Delete Bot' })).toBeNull();
    for (const card of [
      bot(null),
      bot('default'),
      { ...bot('alpha'), kind: 'group' as const, sessionId: 'group-session' },
    ]) {
      view.rerender(
        <BotInfoDrawer language="en" controller={controller(card)} onClose={vi.fn()} />
      );
      expect(screen.queryByRole('button', { name: 'Delete Bot' })).toBeNull();
    }
  });

  it('falls back to the legacy model action when profile configuration is unavailable', async () => {
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: { oriaCore: {} } });
    const c = controller();
    const saved = deferred<boolean>();
    vi.mocked(c.setBotModel).mockReturnValueOnce(saved.promise);
    panel(c);
    fireEvent.click(screen.getByRole('button', { name: 'Model' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Other model' }));
    expect(c.setBotModel).toHaveBeenCalledWith('local', 'other');
    expect(configureProfile).not.toHaveBeenCalled();
    await act(async () => saved.resolve(true));
  });
});

it('localizes the persona, identity and built-in engine in Chinese', async () => {
  render(<BotInfoDrawer language="zh" controller={controller()} onClose={vi.fn()} />);
  expect(await screen.findByRole('textbox', { name: '人格设定' })).toBeTruthy();
  expect(screen.getByText('ID · alpha')).toBeTruthy();
  expect(screen.getByRole('textbox', { name: '名称' })).toBeTruthy();
  expect(screen.queryByRole('textbox', { name: '角色标识' })).toBeNull();
  expect(screen.getByRole('option', { name: 'Oria 内置引擎' })).toHaveProperty('value', 'oriaCore');
});

it('persists and restores per-Bot custody retry ceiling in Interaction & Execution settings', async () => {
  const first = render(<BotInfoDrawer language="zh" controller={controller()} onClose={vi.fn()} />);
  const select = (await screen.findByRole('combobox', {
    name: '托管熔断上限',
  })) as HTMLSelectElement;
  expect(select.value).toBe('default');
  fireEvent.change(select, { target: { value: '12' } });
  expect(select.value).toBe('12');
  first.unmount();

  render(<BotInfoDrawer language="zh" controller={controller()} onClose={vi.fn()} />);
  const reloaded = (await screen.findByRole('combobox', {
    name: '托管熔断上限',
  })) as HTMLSelectElement;
  expect(reloaded.value).toBe('12');
});
