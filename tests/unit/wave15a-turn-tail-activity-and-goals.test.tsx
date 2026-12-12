import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BotAssistantContent,
  BotConversationPane,
  BotTurnTail,
} from '../../src/modules/bot-shell/components/BotConversationPane';
import { BotInteractiveCardsProvider } from '../../src/modules/bot-shell/components/BotInteractiveCards';
import { BotActivityPopover } from '../../src/modules/bot-shell/components/BotActivityPopover';
import type { BotShellController } from '../../src/modules/bot-shell/hooks/useBotShell';
import { useBotShell } from '../../src/modules/bot-shell/hooks/useBotShell';
import type { BotTasksController } from '../../src/modules/bot-shell/hooks/useBotTasks';
import type { BotOriaCoreApi, BotSession } from '../../src/modules/bot-shell/model/types';
import { resetBotRuntimePersistence } from '../../src/modules/bot-shell/model/botRuntimePersistence';
import type { BotTaskRecord } from '../../electron/modules/bot-task-ledger/types';
import type { GroupGoalRecord } from '../../src/modules/bot-shell/model/groupGoalState';

afterEach(() => {
  cleanup();
  resetBotRuntimePersistence();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const draftController = {
  selectedProfile: null,
  activeSessionId: 'session-a',
  modelState: { catalog: null, selection: null, loading: false },
  allCards: [],
  creating: false,
  loading: false,
  running: false,
} as unknown as BotShellController;
const draftText = '```newcc-bot-draft\n{"displayName":"Ada","description":"Research"}\n```';

describe('Bot turn tail and durable card identity', () => {
  it('renders explicit deliverables inside a clean tail and omits empty tails', () => {
    const { container, rerender } = render(
      <BotTurnTail
        language="en"
        text="Created file:///tmp/release-notes.md"
        paths={['/tmp/release-notes.md', '/tmp/diagram.png']}
      />
    );
    const tail = container.querySelector('[data-bot-turn-tail]');
    expect(tail).toBeTruthy();
    expect(
      within(tail as HTMLElement).getByRole('button', {
        name: 'Preview release-notes.md',
      })
    ).toBeTruthy();
    expect(
      within(tail as HTMLElement).getByRole('button', { name: 'diagram.png /tmp/diagram.png' })
    ).toBeTruthy();
    rerender(<BotTurnTail language="en" text="Plain answer with no deliverables." />);
    expect(container.querySelector('[data-bot-turn-tail]')).toBeNull();
  });

  it.each([{ messageUid: 'message-stable' }, { turnId: 'turn-stable', segment: 0 }])(
    'preserves edited card fields after event to history remount with %j',
    (identity) => {
      const content = (id: string) => (
        <BotInteractiveCardsProvider>
          <BotAssistantContent
            key={id}
            message={{ id, ...identity }}
            text={draftText}
            language="en"
            controller={draftController}
          />
        </BotInteractiveCardsProvider>
      );
      const { rerender } = render(content('event:live'));
      fireEvent.click(screen.getByRole('button', { name: 'Edit name' }));
      fireEvent.change(screen.getByRole('textbox', { name: 'Display name' }), {
        target: { value: 'Ada edited by user' },
      });
      rerender(content('history:42'));
      expect(screen.getByRole('heading', { name: 'Ada edited by user' })).toBeTruthy();
      expect(screen.getByText('@ada-edited-by-user')).toBeTruthy();
    }
  );
});

const task = (id: string, status: BotTaskRecord['status']): BotTaskRecord => ({
  id,
  status,
  botId: 'alpha',
  title: `${id} research`,
  prompt: 'Research the release',
  tier: 'long',
  backend: 'oriaCore',
  budget: { maxDurationMs: 60000, maxRetries: 1, checkpointIntervalMs: 10000 },
  createdAt: 1,
  updatedAt: 1,
  retryCount: 0,
  approvals: [],
  tokenUsage: { input: 0, output: 0, total: 0 },
  eventSeq: 0,
});

describe('Bot activity actions', () => {
  it('separates sections, drills into teammates, stops active tasks and clears only completed entries', () => {
    const onOpenTarget = vi.fn();
    const onStopTask = vi.fn();
    const props = {
      language: 'en' as const,
      tasks: [task('live', 'running'), task('finished', 'completed')],
      delegations: [
        { id: 'delegated', sessionId: 'session-a', status: 'running' as const, target: 'Beta' },
      ],
      onOpenTarget,
      onStopTask,
    };
    const { rerender } = render(<BotActivityPopover {...props} />);
    fireEvent.click(screen.getByRole('button', { name: /Activity/ }));
    const dialog = screen.getByRole('dialog', { name: 'Activity' });
    expect(within(dialog).getByRole('heading', { name: 'Active' })).toBeTruthy();
    expect(within(dialog).getByRole('heading', { name: 'Completed' })).toBeTruthy();
    const drill = within(dialog).getByRole('button', { name: /Beta/ });
    const details = drill.closest('details');
    if (details) fireEvent.click(details.querySelector('summary')!);
    fireEvent.click(drill);
    expect(onOpenTarget).toHaveBeenCalledWith('Beta');
    fireEvent.click(within(dialog).getByRole('button', { name: /Stop/ }));
    expect(onStopTask).toHaveBeenCalledWith('live');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Clear completed' }));
    expect(within(dialog).queryByText('finished research')).toBeNull();
    expect(within(dialog).getByText('live research')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: /Beta/ })).toBeTruthy();
    rerender(
      <BotActivityPopover
        {...props}
        tasks={[...props.tasks, task('finished', 'running')].filter((entry, index) => index !== 1)}
      />
    );
    expect(screen.getByText('finished research')).toBeTruthy();
  });
});

async function paneController() {
  const profile = (name: string) => ({
    name,
    profile: name.toLowerCase(),
    isDefault: false,
    path: '',
    gatewayRunning: false,
    model: null,
    provider: null,
    skillCount: 0,
    description: '',
    descriptionAuto: false,
  });
  const session: BotSession = {
    sessionId: 'session-a',
    storedSessionId: 'session-a',
    profile: 'alpha',
    title: 'Chat',
    updatedAt: '2026-11-30',
    parentSessionId: null,
    pinned: false,
    source: 'desktop',
    archived: false,
    semanticArchive: null,
    workspaceKind: 'projectless',
    projectId: null,
    cwd: null,
  };
  const api: BotOriaCoreApi = {
    listProfiles: vi.fn(async () => ['alpha', 'beta']),
    getProfileCatalog: vi.fn(async () => ({
      activeProfile: null,
      profiles: [profile('Alpha'), profile('Beta')],
    })),
    listSessions: vi.fn(async () => [session]),
    activateSession: vi.fn(async () => {}),
    getHistory: vi.fn(async () => []),
    createSession: vi.fn(async () => session),
    submitPrompt: vi.fn(async () => ({ accepted: true as const })),
    interrupt: vi.fn(async () => ({ accepted: true as const, status: 'interrupted' as const })),
    createProfile: vi.fn(async () => profile('New')),
    onEvent: vi.fn(() => () => {}),
  };
  vi.stubGlobal('electronAPI', { oriaCore: api });
  const hook = renderHook(() => useBotShell('en'));
  await waitFor(() => expect(hook.result.current.activeSessionId).toBe('session-a'));
  return hook.result;
}

describe('Conversation pane integration', () => {
  it('keeps the card DOM mounted when the live message settles into history', async () => {
    const controller = await paneController();
    const pane = (id: string) => (
      <BotInteractiveCardsProvider>
        <BotConversationPane
          language="en"
          controller={{
            ...controller.current,
            selectedProfile: null,
            selectedBot: { ...controller.current.selectedBot!, profile: null },
            thread: {
              ...controller.current.thread,
              messages: [{ id, messageUid: 'stable-pane', role: 'assistant', text: draftText }],
            },
          }}
        />
      </BotInteractiveCardsProvider>
    );
    const { rerender } = render(pane('event:live'));
    fireEvent.click(screen.getByRole('button', { name: 'Edit name' }));
    const field = screen.getByRole('textbox', { name: 'Display name' });
    fireEvent.change(field, { target: { value: 'Edited in pane' } });
    rerender(pane('history:1'));
    expect(screen.getByRole('textbox', { name: 'Display name' })).toBe(field);
    expect((field as HTMLInputElement).value).toBe('Edited in pane');
  });

  it('routes teammate activity to its Bot conversation and stops the ledger task', async () => {
    const controller = await paneController();
    const cancelTask = vi.fn(async () => {});
    const tasks = [task('live', 'running')];
    const taskController = { tasks, cancelTask } as unknown as BotTasksController;
    render(
      <BotConversationPane
        language="en"
        tasksController={taskController}
        controller={{
          ...controller.current,
          taskRecoveries: [
            { id: 'delegation', sessionId: 'session-a', status: 'running', target: 'Beta' },
          ],
        }}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /Activity/ }));
    fireEvent.click(screen.getByRole('button', { name: /Stop task/ }));
    expect(cancelTask).toHaveBeenCalledWith('live');
    fireEvent.click(screen.getByRole('button', { name: 'Open target: Beta' }));
    await waitFor(() => expect(controller.current.selectedBot?.profile).toBe('beta'));
  });
});

const goal: GroupGoalRecord = {
  version: 0,
  goalId: 'goal-release',
  roomId: 'release',
  title: 'Ship release',
  criteria: ['Verified'],
  stages: [],
  status: 'aligning',
  stagnationCount: 0,
  lastProgressAt: 1,
  updatedAt: 1,
};

describe('BotGoalStore durability', () => {
  it('restores renderer goals from the real host store after localStorage is reset', async () => {
    const { BotGoalStore } = await import('../../electron/modules/bot-task-ledger/goal-store');
    const goals = await import('../../src/modules/bot-shell/model/groupGoalState');
    const dir = await mkdtemp(join(tmpdir(), 'wave15a-hydration-'));
    try {
      goals.resetGroupGoalStorage();
      const store = new BotGoalStore(dir);
      vi.stubGlobal('electronAPI', {
        botGoals: {
          list: () => store.list(),
          save: (...args: Parameters<typeof store.save>) => store.save(...args),
          remove: (roomId: string) => store.remove(roomId),
        },
      });
      expect(goals.saveGroupGoal(goal).status).toBe('saved');
      await waitFor(async () =>
        expect(await store.get('release')).toMatchObject({ title: 'Ship release' })
      );
      goals.resetGroupGoalStorage();
      expect(goals.readGroupGoal('release')).toBeNull();
      await goals.hydrateGroupGoalsFromHost();
      expect(goals.readGroupGoal('release')).toMatchObject({ title: 'Ship release', version: 1 });
    } finally {
      goals.resetGroupGoalStorage();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('persists complete snapshots across instances and rejects stale writers', async () => {
    const { BotGoalStore } = await import('../../electron/modules/bot-task-ledger/goal-store');
    const dir = await mkdtemp(join(tmpdir(), 'wave15a-goals-'));
    try {
      const writer = new BotGoalStore(dir);
      const saved = await writer.save('release', goal, 0);
      expect(saved).toMatchObject({ ok: true, goal: { version: 1 } });
      const reader = new BotGoalStore(dir);
      expect(await reader.get('release')).toMatchObject({ title: 'Ship release', version: 1 });
      expect(await reader.list()).toHaveLength(1);
      const results = await Promise.all([
        writer.save('release', { ...goal, title: 'Writer A' }, 1),
        reader.save('release', { ...goal, title: 'Writer B' }, 1),
      ]);
      expect(results.filter((entry) => entry.ok)).toHaveLength(1);
      expect(results.find((entry) => !entry.ok)).toMatchObject({
        ok: false,
        conflict: true,
        current: { version: 2 },
      });
      expect(JSON.parse(await readFile(join(dir, 'group-goals.json'), 'utf8'))).toBeTruthy();
      expect((await readdir(dir)).filter((name) => name !== 'group-goals.json')).toEqual([]);
      await reader.remove('release');
      expect(await writer.get('release')).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
