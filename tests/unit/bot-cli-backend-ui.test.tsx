import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BotCreateModal } from '../../src/modules/bot-shell/components/BotCreateModal';
import { BotListSidebar } from '../../src/modules/bot-shell/components/BotListSidebar';
import { BotProfileSettingsPanel } from '../../src/modules/bot-shell/components/BotProfileSettingsPanel';
import type { BotShellController } from '../../src/modules/bot-shell/hooks/useBotShell';
import { botShellPromptWithContext } from '../../src/modules/bot-shell/hooks/useBotShellPromptContext';
import { groupCandidates } from '../../src/modules/bot-shell/model/groupCandidates';
import type {
  BotCardView,
  BotCreateInput,
  BotLanguage,
  BotModelState,
  BotProfile,
} from '../../src/modules/bot-shell/model/types';
import {
  isCliBackedDirectCard,
  readBotBackendConfig,
  resetBotBackendStorage,
  writeBotBackendConfig,
} from '../../src/shared/lib/botBackendStorage';

type Hermes = ElectronAPI['oriaCore'];
const modelState: BotModelState = {
  catalog: null,
  selection: null,
  loading: false,
  saving: false,
  error: null,
  feedback: null,
  confirmation: null,
};
const bot = (profile = 'alpha', displayName = 'Alpha'): BotCardView => ({
  id: profile,
  profile,
  displayName,
  subtitle: '',
  updatedAt: null,
  running: false,
  linkedSessionCount: 0,
  linkedRoutineCount: 0,
  kind: 'direct',
});
const snapshot = (name = 'alpha'): Awaited<ReturnType<Hermes['describeProfile']>> => ({
  name,
  description: `${name} description`,
  soul: `# ${name} soul`,
  model: { provider: null, default: null },
  skills: [],
  toolsets: [],
  toolsetsPinned: false,
  mcpServers: [],
});
function installBridge(value?: unknown) {
  Object.defineProperty(window, 'electronAPI', { configurable: true, value });
}
function controller(selectedBot = bot()) {
  return {
    selectedBot,
    modelState,
    updateBotAppearance: vi.fn(),
    randomizeBotAppearance: vi.fn(),
    setBotModel: vi.fn(async () => true),
    deleteBot: vi.fn(async () => true),
  } as unknown as BotShellController;
}
function createModal(language: BotLanguage = 'en') {
  const onCreate = vi.fn<(input: BotCreateInput) => Promise<boolean>>(async () => true);
  const view = render(
    <BotCreateModal
      language={language}
      creating={false}
      onCreate={onCreate}
      onClose={vi.fn()}
      modelState={modelState}
    />
  );
  fireEvent.change(
    screen.getByRole('textbox', {
      name: language === 'zh' ? '备注名称（支持中文）' : 'Display name (optional)',
    }),
    {
      target: { value: 'CLI Assistant' },
    }
  );
  return { ...view, onCreate };
}
function chooseEngine(engine: string, language: BotLanguage = 'en') {
  fireEvent.change(
    screen.getByRole('combobox', { name: language === 'zh' ? '执行引擎' : 'Execution Engine' }),
    {
      target: { value: engine },
    }
  );
}
function saveProfile(language: BotLanguage = 'en') {
  fireEvent.click(
    screen.getByRole('button', { name: language === 'zh' ? '保存资料' : 'Save profile' })
  );
}
let configureProfile: ReturnType<typeof vi.fn<Hermes['configureProfile']>>;
beforeEach(() => {
  localStorage.clear();
  resetBotBackendStorage();
  configureProfile = vi.fn(async () => ({
    ok: true,
    applied: { description: true, soul: true },
  }));
  installBridge({
    oriaCoreRuntime: {
      describeProfile: vi.fn<Hermes['describeProfile']>(async ({ profile }) =>
        snapshot(profile ?? 'default')
      ),
      configureProfile,
    },
  });
});
afterEach(() => {
  cleanup();
  resetBotBackendStorage();
  localStorage.clear();
  installBridge(undefined);
  vi.restoreAllMocks();
});

describe('CLI Bot backend persistence', () => {
  it('reports a successful write and persists normalized CLI options', () => {
    expect(
      writeBotBackendConfig(' Alpha ', {
        engine: 'codex-cli',
        cwd: ' /workspace/project ',
        permissionMode: 'read-only',
      })
    ).toBe(true);
    expect(readBotBackendConfig('alpha')).toEqual({
      engine: 'codex-cli',
      cwd: '/workspace/project',
      permissionMode: 'read-only',
    });
  });

  it('reports success when returning a persisted CLI profile to Hermes', () => {
    writeBotBackendConfig('alpha', { engine: 'claude-code' });
    expect(writeBotBackendConfig('alpha', { engine: 'oriaCore' })).toBe(true);
    expect(readBotBackendConfig('alpha')).toEqual({ engine: 'oriaCore' });
  });

  it.each(['codex-cli', 'oriaCore'] as const)(
    'reports a failed %s write and preserves the saved backend when storage rejects it',
    (engine) => {
      writeBotBackendConfig('alpha', { engine: 'claude-code', cwd: '/saved' });
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('Storage quota exceeded', 'QuotaExceededError');
      });
      expect(writeBotBackendConfig('alpha', { engine })).toBe(false);
      expect(readBotBackendConfig('alpha')).toEqual({
        engine: 'claude-code',
        cwd: '/saved',
        permissionMode: 'workspace-write',
      });
    }
  );

  it('reports failure when there is no browser window', () => {
    vi.stubGlobal('window', undefined);
    try {
      expect(writeBotBackendConfig('alpha', { engine: 'codex-cli' })).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each(['missing', 'blocked'] as const)(
    'reports failure when localStorage is %s',
    (availability) => {
      const storage = vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
        if (availability === 'blocked') throw new DOMException('Access denied', 'SecurityError');
        return undefined as unknown as Storage;
      });
      try {
        expect(writeBotBackendConfig('alpha', { engine: 'codex-cli' })).toBe(false);
      } finally {
        storage.mockRestore();
      }
    }
  );
});

describe('CLI Bot conversation eligibility', () => {
  it.each([
    { kind: 'direct', profile: 'codex', sessionId: undefined, expected: true },
    { kind: 'direct', profile: 'claude', sessionId: null, expected: true },
    { kind: 'direct', profile: null, sessionId: undefined, expected: true },
    { kind: 'direct', profile: 'oriaCore', sessionId: undefined, expected: false },
    { kind: 'direct', profile: 'codex', sessionId: 'pinned-session', expected: false },
    { kind: 'group', profile: 'codex', sessionId: undefined, expected: false },
    { kind: 'group', profile: 'claude', sessionId: 'group-session', expected: false },
    { kind: 'other', profile: 'codex', sessionId: undefined, expected: false },
  ])('classifies $kind $profile session=$sessionId as CLI=$expected', (card) => {
    writeBotBackendConfig('codex', { engine: 'codex-cli' });
    writeBotBackendConfig('claude', { engine: 'claude-code' });
    writeBotBackendConfig(null, { engine: 'codex-cli' });
    expect(isCliBackedDirectCard).toEqual(expect.any(Function));
    expect(isCliBackedDirectCard(card)).toBe(card.expected);
  });

  it('offers only durable Hermes profiles to group collaboration', () => {
    writeBotBackendConfig('codex', { engine: 'codex-cli' });
    writeBotBackendConfig('claude', { engine: 'claude-code' });
    expect(
      groupCandidates([
        bot('codex', 'Codex Assistant'),
        bot('oriaCore', 'Hermes Assistant'),
        { ...bot('default', 'Chief'), id: 'default', profile: null },
        bot('claude', 'Claude Assistant'),
        { ...bot('pinned', 'Pinned conversation'), sessionId: 'pinned-session' },
        { ...bot('group', 'Group conversation'), kind: 'group', sessionId: 'group-session' },
      ])
    ).toEqual([
      { member_id: 'default', profile: 'default', handle: 'chief', display_name: 'Chief' },
      {
        member_id: 'oriaCore',
        profile: 'oriaCore',
        handle: 'oriacore',
        display_name: 'Hermes Assistant',
      },
    ]);
  });

  it('excludes Chief from group candidates when its default profile uses a CLI engine', () => {
    writeBotBackendConfig(null, { engine: 'codex-cli' });
    expect(groupCandidates([{ ...bot('default', 'Chief'), id: 'default', profile: null }])).toEqual(
      []
    );
  });

  it('includes a profile in groups again after switching back to Hermes', () => {
    writeBotBackendConfig('alpha', { engine: 'codex-cli' });
    expect(groupCandidates([bot()])).toEqual([]);
    writeBotBackendConfig('alpha', { engine: 'oriaCore' });
    expect(groupCandidates([bot()])).toEqual([
      { member_id: 'alpha', profile: 'alpha', handle: 'alpha', display_name: 'Alpha' },
    ]);
  });

  it('lists CLI Bots in the Chief roster marked cli so delegation can skip them', () => {
    writeBotBackendConfig('codex', { engine: 'codex-cli' });
    writeBotBackendConfig('claude', { engine: 'claude-code' });
    const profiles: BotProfile[] = [
      { profile: null, name: 'Chief' },
      { profile: 'codex', name: 'Codex Assistant' },
      { profile: 'writer', name: 'Writer', description: 'Draft reports' },
      { profile: 'claude', name: 'Claude Assistant' },
      { profile: 'group', name: 'Group conversation', kind: 'group' },
    ];
    const prompt = botShellPromptWithContext('Coordinate the work', null, true, profiles);
    const context = JSON.parse(prompt.split('<oria-bot-delegation-context>\n')[1].split('\n</')[0]);
    expect(context.bots).toEqual([
      { displayName: 'Codex Assistant', slug: 'codex', description: '', engine: 'cli' },
      { displayName: 'Writer', slug: 'writer', description: 'Draft reports' },
      { displayName: 'Claude Assistant', slug: 'claude', description: '', engine: 'cli' },
    ]);
    expect(prompt.startsWith('Coordinate the work\n\n')).toBe(true);
  });

  it('still names CLI-only partners so Chief knows they exist but cannot delegate to them', () => {
    writeBotBackendConfig('alpha', { engine: 'claude-code' });
    const prompt = botShellPromptWithContext('Coordinate the work', null, true, [
      { profile: null, name: 'Chief' },
      { profile: 'alpha', name: 'Alpha' },
    ]);
    const context = JSON.parse(prompt.split('<oria-bot-delegation-context>\n')[1].split('\n</')[0]);
    expect(context.bots).toEqual([
      { displayName: 'Alpha', slug: 'alpha', description: '', engine: 'cli' },
    ]);
    expect(context.guidance.some((line: string) => line.includes('engine "cli"'))).toBe(true);
  });
});

describe('CLI Bot creation', () => {
  it('defaults to Hermes, hides CLI fields, and submits the Hermes backend', async () => {
    const { onCreate } = createModal();
    expect(screen.getByRole('combobox', { name: 'Execution Engine' })).toHaveProperty(
      'value',
      'oriaCore'
    );
    expect(screen.queryByRole('textbox', { name: 'Working directory' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Permission mode' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Create Bot', exact: true }));
    await waitFor(() =>
      expect(onCreate).toHaveBeenCalledWith(
        expect.objectContaining({ backend: { engine: 'oriaCore' } })
      )
    );
  });

  it.each([
    {
      engine: 'codex-cli',
      cwd: '  /workspace/project  ',
      permissionMode: 'read-only',
      language: 'en' as const,
    },
    {
      engine: 'claude-code',
      cwd: '   ',
      permissionMode: 'workspace-write',
      language: 'zh' as const,
    },
  ])(
    'submits $engine with optional cwd and $permissionMode permission',
    async ({ engine, cwd, permissionMode, language }) => {
      const { onCreate } = createModal(language);
      chooseEngine(engine, language);
      const permission = screen.getByRole('combobox', {
        name: language === 'zh' ? '权限模式' : 'Permission mode',
      });
      expect(permission).toHaveProperty('value', 'workspace-write');
      expect(
        within(permission).getByRole('option', { name: language === 'zh' ? '只读' : 'Read-Only' })
      ).toHaveProperty('value', 'read-only');
      expect(
        within(permission).getByRole('option', {
          name: language === 'zh' ? '工作区写入' : 'Workspace-Write',
        })
      ).toHaveProperty('value', 'workspace-write');
      fireEvent.change(
        screen.getByRole('textbox', { name: language === 'zh' ? '工作目录' : 'Working directory' }),
        { target: { value: cwd } }
      );
      if (permissionMode === 'read-only')
        fireEvent.change(permission, { target: { value: permissionMode } });
      fireEvent.click(
        screen.getByRole('button', {
          name: language === 'zh' ? '创建 Bot' : 'Create Bot',
          exact: true,
        })
      );
      await waitFor(() => expect(onCreate).toHaveBeenCalledOnce());
      const submitted = onCreate.mock.calls[0][0];
      expect(submitted).toEqual(
        expect.objectContaining({
          backend: { engine, cwd: cwd.trim() || undefined, permissionMode },
        })
      );
    }
  );

  it.each(['missing', 'rejected'] as const)(
    'allows CLI creation when detection bridge is %s',
    async (mode) => {
      const detect = vi.fn(async () => {
        throw new Error('Detection unavailable');
      });
      installBridge(mode === 'missing' ? undefined : { cliAgentBot: { detect } });
      const { onCreate } = createModal();
      if (mode === 'rejected') await waitFor(() => expect(detect).toHaveBeenCalledOnce());
      chooseEngine('codex-cli');
      expect(screen.getByRole('combobox', { name: 'Execution Engine' })).toHaveProperty(
        'value',
        'codex-cli'
      );
      fireEvent.click(screen.getByRole('button', { name: 'Create Bot', exact: true }));
      await waitFor(() =>
        expect(onCreate).toHaveBeenCalledWith(
          expect.objectContaining({
            backend: { engine: 'codex-cli', cwd: undefined, permissionMode: 'workspace-write' },
          })
        )
      );
    }
  );

  it.each(['en', 'zh'] as const)(
    'shows selected CLI detection status without blocking an unavailable engine in %s',
    async (language) => {
      const detect = vi.fn<NonNullable<ElectronAPI['cliAgentBot']>['detect']>(async () => [
        { engine: 'codex-cli', available: true, version: 'codex-cli 0.146.0' },
        { engine: 'claude-code', available: false },
      ]);
      installBridge({ cliAgentBot: { detect } });
      const { onCreate } = createModal(language);
      await waitFor(() => expect(detect).toHaveBeenCalledOnce());
      chooseEngine('codex-cli', language);
      expect(
        await screen.findByText(
          language === 'zh' ? /可用.*codex-cli 0\.146\.0/ : /Ready.*codex-cli 0\.146\.0/
        )
      ).toBeTruthy();
      chooseEngine('claude-code', language);
      expect(await screen.findByText(language === 'zh' ? '未检测到' : 'Not found')).toBeTruthy();
      const engine = screen.getByRole('combobox', {
        name: language === 'zh' ? '执行引擎' : 'Execution Engine',
      });
      expect(within(engine).getByRole('option', { name: 'Claude Code' })).toHaveProperty(
        'disabled',
        false
      );
      expect(engine).toHaveProperty('value', 'claude-code');
      fireEvent.click(
        screen.getByRole('button', {
          name: language === 'zh' ? '创建 Bot' : 'Create Bot',
          exact: true,
        })
      );
      await waitFor(() =>
        expect(onCreate).toHaveBeenCalledWith(
          expect.objectContaining({
            backend: { engine: 'claude-code', cwd: undefined, permissionMode: 'workspace-write' },
          })
        )
      );
    }
  );
});

describe('CLI Bot profile settings', () => {
  it('marks an engine draft dirty and persists it locally without configuring Hermes', async () => {
    const onDirtyChange = vi.fn();
    render(
      <BotProfileSettingsPanel
        language="en"
        controller={controller()}
        onDirtyChange={onDirtyChange}
      />
    );
    await screen.findByRole('textbox', { name: 'Persona' });
    chooseEngine('codex-cli');
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true, expect.any(Function)));
    expect(readBotBackendConfig('alpha')).toEqual({ engine: 'oriaCore' });
    saveProfile();
    await waitFor(() =>
      expect(readBotBackendConfig('alpha')).toEqual({
        engine: 'codex-cli',
        cwd: undefined,
        permissionMode: 'workspace-write',
      })
    );
    expect(configureProfile).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(onDirtyChange).toHaveBeenLastCalledWith(false, expect.any(Function))
    );
  });

  it('loads saved CLI options, saves edits, and restores them when reopened', async () => {
    writeBotBackendConfig('alpha', {
      engine: 'claude-code',
      cwd: '/old',
      permissionMode: 'read-only',
    });
    const c = controller();
    const view = render(<BotProfileSettingsPanel language="zh" controller={c} />);
    await screen.findByRole('textbox', { name: '人格设定' });
    expect(screen.getByRole('combobox', { name: '执行引擎' })).toHaveProperty(
      'value',
      'claude-code'
    );
    expect(screen.getByRole('textbox', { name: '工作目录' })).toHaveProperty('value', '/old');
    expect(screen.getByRole('combobox', { name: '权限模式' })).toHaveProperty('value', 'read-only');
    fireEvent.change(screen.getByRole('textbox', { name: '工作目录' }), {
      target: { value: ' /new/workspace ' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: '权限模式' }), {
      target: { value: 'workspace-write' },
    });
    saveProfile('zh');
    await waitFor(() =>
      expect(readBotBackendConfig('alpha')).toEqual({
        engine: 'claude-code',
        cwd: '/new/workspace',
        permissionMode: 'workspace-write',
      })
    );
    view.unmount();
    render(<BotProfileSettingsPanel language="zh" controller={c} />);
    expect(await screen.findByRole('textbox', { name: '工作目录' })).toHaveProperty(
      'value',
      '/new/workspace'
    );
    expect(screen.getByRole('combobox', { name: '权限模式' })).toHaveProperty(
      'value',
      'workspace-write'
    );
    expect(configureProfile).not.toHaveBeenCalled();
  });

  it('removes stored CLI settings when switching back to Hermes', async () => {
    writeBotBackendConfig('alpha', {
      engine: 'codex-cli',
      cwd: '/workspace',
      permissionMode: 'read-only',
    });
    render(<BotProfileSettingsPanel language="en" controller={controller()} />);
    await screen.findByRole('textbox', { name: 'Persona' });
    chooseEngine('oriaCore');
    expect(screen.queryByRole('textbox', { name: 'Working directory' })).toBeNull();
    saveProfile();
    await waitFor(() => expect(readBotBackendConfig('alpha')).toEqual({ engine: 'oriaCore' }));
    expect(configureProfile).not.toHaveBeenCalled();
  });

  it('discards engine and CLI option drafts through the dirty callback', async () => {
    writeBotBackendConfig('alpha', {
      engine: 'claude-code',
      cwd: '/saved',
      permissionMode: 'read-only',
    });
    const onDirtyChange = vi.fn();
    render(
      <BotProfileSettingsPanel
        language="en"
        controller={controller()}
        onDirtyChange={onDirtyChange}
      />
    );
    await screen.findByRole('textbox', { name: 'Persona' });
    chooseEngine('codex-cli');
    fireEvent.change(screen.getByRole('textbox', { name: 'Working directory' }), {
      target: { value: '/draft' },
    });
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(true, expect.any(Function)));
    const discard = onDirtyChange.mock.calls.at(-1)![1] as () => void;
    act(discard);
    expect(screen.getByRole('combobox', { name: 'Execution Engine' })).toHaveProperty(
      'value',
      'claude-code'
    );
    expect(screen.getByRole('textbox', { name: 'Working directory' })).toHaveProperty(
      'value',
      '/saved'
    );
    expect(screen.getByRole('combobox', { name: 'Permission mode' })).toHaveProperty(
      'value',
      'read-only'
    );
    await waitFor(() =>
      expect(onDirtyChange).toHaveBeenLastCalledWith(false, expect.any(Function))
    );
    expect(readBotBackendConfig('alpha')).toEqual({
      engine: 'claude-code',
      cwd: '/saved',
      permissionMode: 'read-only',
    });
  });

  it('saves backend settings without a runtime bridge', async () => {
    installBridge(undefined);
    render(<BotProfileSettingsPanel language="en" controller={controller()} />);
    chooseEngine('claude-code');
    saveProfile();
    await waitFor(() =>
      expect(readBotBackendConfig('alpha')).toEqual({
        engine: 'claude-code',
        cwd: undefined,
        permissionMode: 'workspace-write',
      })
    );
  });
});

describe('CLI Bot sidebar badges', () => {
  it('labels direct CLI bots and keeps Hermes and a group sharing the CLI profile unlabelled', () => {
    writeBotBackendConfig('codex', { engine: 'codex-cli' });
    writeBotBackendConfig('claude', { engine: 'claude-code' });
    const cards: BotCardView[] = [
      bot('oriaCore', 'Hermes Assistant'),
      bot('codex', 'Codex Assistant'),
      bot('claude', 'Claude Assistant'),
      {
        ...bot('codex', 'Shared Group'),
        id: 'group-codex',
        kind: 'group',
        sessionId: 'group-session',
      },
    ];
    render(
      <BotListSidebar
        language="en"
        cards={cards}
        selectedProfile="oriaCore"
        search=""
        onSearch={vi.fn()}
        onSelect={vi.fn()}
        onCreate={vi.fn(async () => true)}
        canCreate
        creating={false}
        loading={false}
        onSwitchToWorkbench={vi.fn()}
      />
    );
    for (const [name, label] of [
      ['Codex Assistant', 'CLI'],
      ['Claude Assistant', 'Claude'],
    ]) {
      const card = screen.getByRole('button', { name: `Select Bot ${name}` });
      expect(within(card).getByText(label).classList.contains('bot-chief-badge')).toBe(true);
    }
    for (const name of ['Hermes Assistant', 'Shared Group']) {
      const card = screen.getByRole('button', { name: `Select Bot ${name}` });
      expect(card.querySelector('.bot-chief-badge[title]')).toBeNull();
    }
  });
});
