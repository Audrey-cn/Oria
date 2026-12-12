import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BotTaskRecord } from '../../electron/modules/bot-task-ledger/types';
import { BotDeviceRows } from '../../src/modules/bot-shell/components/BotEnvironmentCard';
import { BotRoutineModal } from '../../src/modules/bot-shell/components/BotRoutineModal';
import { BotInfoDrawer } from '../../src/modules/bot-shell/components/BotInfoDrawer';
import {
  useBotShell,
  type BotShellController,
} from '../../src/modules/bot-shell/hooks/useBotShell';
import type { BotTasksController } from '../../src/modules/bot-shell/hooks/useBotTasks';
import type { BotMessage, BotRoutineSummary } from '../../src/modules/bot-shell/model/types';
import { collectBotOutputPaths } from '../../src/modules/bot-shell/model/botOutputPaths';
import { projectBotActivityFeed } from '../../src/modules/bot-shell/model/botActivityFeed';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const routine = (id: string, extra: Partial<BotRoutineSummary> = {}): BotRoutineSummary => ({
  id,
  name: id,
  profile: 'studio',
  enabled: true,
  ...extra,
});

const message = (id: string, fields: Partial<BotMessage>): BotMessage => ({
  id,
  role: 'assistant',
  text: '',
  ...fields,
});

function controller(
  routines: BotRoutineSummary[] = [],
  messages: BotMessage[] = []
): BotShellController {
  return {
    selectedProfile: 'studio',
    selectedBot: {
      profile: 'studio',
      id: 'profile:studio',
      displayName: 'Studio',
      subtitle: '',
      running: false,
      updatedAt: null,
      linkedRoutineCount: routines.length,
      linkedSessionCount: 1,
      kind: 'direct',
    },
    activeSessionId: 'studio-session',
    workspace: '/project',
    drawerTab: 'tasks',
    thread: {
      messages,
      draft: '',
      running: false,
      loaded: true,
      loading: false,
      error: null,
      revision: 0,
    },
    info: { routines, memory: null, memories: null, loading: false, errors: {} },
    archives: [],
    refreshInfo: vi.fn(),
    toggleRoutine: vi.fn(),
    setDrawerTab: vi.fn(),
    modelState: { catalog: null, selection: null },
  } as unknown as BotShellController;
}

function section(name: string) {
  return within(screen.getByRole('heading', { name }).closest('section')!);
}

function cronBridge() {
  return {
    createHubCronJob: vi.fn().mockResolvedValue({ id: 'new-id' }),
    getHubCronJob: vi.fn(async () => ({
      id: 'Digest',
      name: 'Morning digest',
      prompt: 'Summarize my notes',
      schedule: { kind: 'cron', expr: '30 9 * * 1-5', display: 'Weekdays' },
    })),
    updateHubCronJob: vi.fn().mockResolvedValue({ id: 'Digest' }),
    triggerHubCronJob: vi.fn().mockResolvedValue({ id: 'Digest' }),
    deleteHubCronJob: vi.fn().mockResolvedValue({ ok: true }),
  };
}

describe('inline routines', () => {
  it('prefills new-routine defaults from the caller without touching loaded jobs', async () => {
    const runtime = {
      ...cronBridge(),
      getCronDeliveryTargets: vi.fn(async () => [
        { id: 'team', name: '筹备群', homeTargetSet: true },
      ]),
    };
    vi.stubGlobal('electronAPI', { oriaCoreRuntime: runtime });
    render(
      <BotRoutineModal
        routineId={null}
        profile={null}
        language="zh"
        defaults={{
          name: '每日早报',
          prompt: '汇总今天的重点和待办事项，生成一份简明早报。',
          schedule: '0 9 * * *',
          deliver: 'local',
        }}
        onClose={vi.fn()}
        onChanged={vi.fn()}
      />
    );
    const dialog = within(screen.getByRole('dialog'));
    expect((dialog.getByRole('textbox', { name: '名称' }) as HTMLInputElement).value).toBe(
      '每日早报'
    );
    expect((dialog.getByRole('textbox', { name: '提示词' }) as HTMLTextAreaElement).value).toBe(
      '汇总今天的重点和待办事项，生成一份简明早报。'
    );
    expect(dialog.getByRole('button', { name: '每天' }).getAttribute('aria-pressed')).toBe('true');
    expect((dialog.getByRole('combobox', { name: '投递目标' }) as HTMLSelectElement).value).toBe(
      'local'
    );
    fireEvent.click(dialog.getByRole('button', { name: '创建' }));
    await waitFor(() =>
      expect(runtime.createHubCronJob).toHaveBeenCalledWith({
        profile: null,
        payload: {
          name: '每日早报',
          schedule: '0 9 * * *',
          prompt: '汇总今天的重点和待办事项，生成一份简明早报。',
          deliver: 'local',
        },
      })
    );
    expect(runtime.createHubCronJob).toHaveBeenCalledOnce();
  });

  it('keeps a new weekly schedule local until the user explicitly selects a destination', async () => {
    const runtime = {
      ...cronBridge(),
      getCronDeliveryTargets: vi.fn(async () => [
        { id: 'team', name: '筹备群', homeTargetSet: true },
        { id: 'other', name: '未配置群', homeTargetSet: false },
      ]),
    };
    vi.stubGlobal('electronAPI', { oriaCoreRuntime: runtime });
    render(
      <BotRoutineModal
        routineId={null}
        profile="studio"
        language="zh"
        onClose={vi.fn()}
        onChanged={vi.fn()}
      />
    );
    const dialog = within(screen.getByRole('dialog'));
    await dialog.findByRole('option', { name: '筹备群' });
    expect(runtime.getCronDeliveryTargets).toHaveBeenCalledWith({ profile: 'studio' });
    expect(dialog.queryByRole('option', { name: '未配置群' })).toBeNull();
    const target = dialog.getByRole('combobox', { name: '投递目标' }) as HTMLSelectElement;
    expect(target.value).toBe('local');
    fireEvent.change(target, { target: { value: 'team' } });
    fireEvent.click(dialog.getByRole('button', { name: '每天' }));
    fireEvent.click(dialog.getByRole('button', { name: '每周' }));
    fireEvent.change(dialog.getByLabelText('星期'), { target: { value: '3' } });
    fireEvent.change(dialog.getByLabelText('时间'), { target: { value: '16:45' } });
    fireEvent.change(dialog.getByRole('textbox', { name: '提示词' }), {
      target: { value: '汇总报名表' },
    });
    fireEvent.change(dialog.getByRole('textbox', { name: '名称' }), { target: { value: '周报' } });
    expect(runtime.createHubCronJob).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole('button', { name: '创建' }));
    await waitFor(() =>
      expect(runtime.createHubCronJob).toHaveBeenCalledWith({
        profile: 'studio',
        payload: { name: '周报', schedule: '45 16 * * 3', prompt: '汇总报名表', deliver: 'team' },
      })
    );
    expect(runtime.createHubCronJob).toHaveBeenCalledOnce();
  });

  it('folds after three, preserves the state switches and removes standalone routine actions', () => {
    vi.stubGlobal('electronAPI', { oriaCoreRuntime: cronBridge() });
    const c = controller(['Digest', 'Publish', 'Backup', 'Review'].map((name) => routine(name)));
    render(<BotInfoDrawer language="zh" controller={c} onClose={vi.fn()} />);
    const list = section('近期活动');
    expect(screen.queryByRole('heading', { name: '例行任务' })).toBeNull();
    for (const name of ['Digest', 'Publish', 'Backup'])
      fireEvent.click(list.getByRole('button', { name }));
    expect(list.getAllByRole('switch')).toHaveLength(3);
    expect(list.queryByText('Review')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getAllByRole('tab')).toHaveLength(2);
    expect(list.queryByRole('button', { name: '管理' })).toBeNull();
    expect(list.queryByRole('button', { name: '新建例行任务' })).toBeNull();
    fireEvent.click(list.getByRole('button', { name: '显示更多 (1)' }));
    fireEvent.click(list.getByRole('button', { name: 'Review' }));
    expect(list.getByRole('switch', { name: 'Review' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(list.getByRole('button', { name: '收起' }));
    expect(list.queryByText('Review')).toBeNull();
  });

  it.each([
    ['每天 09:00', '0 9 * * *'],
    ['工作日 09:30', '30 9 * * 1-5'],
    ['每小时', '0 * * * *'],
    ['自定义', 'every 45m'],
  ])('creates a scoped routine with the %s schedule', async (label, schedule) => {
    const runtime = cronBridge();
    vi.stubGlobal('electronAPI', { oriaCoreRuntime: runtime });
    const c = controller();
    function CreateRoutine() {
      const [open, setOpen] = useState(true);
      return (
        open && (
          <BotRoutineModal
            routineId={null}
            profile="studio"
            language="zh"
            onClose={() => setOpen(false)}
            onChanged={c.refreshInfo!}
          />
        )
      );
    }
    render(<CreateRoutine />);
    const dialog = within(screen.getByRole('dialog', { name: '新建例行任务' }));
    fireEvent.change(dialog.getByRole('textbox', { name: '名称' }), { target: { value: '站会' } });
    fireEvent.change(dialog.getByRole('textbox', { name: '提示词' }), {
      target: { value: '整理今天的进度' },
    });
    fireEvent.click(dialog.getByRole('button', { name: label }));
    if (label === '自定义') {
      fireEvent.change(dialog.getByRole('textbox', { name: '自定义运行计划' }), {
        target: { value: schedule },
      });
    }
    fireEvent.click(dialog.getByRole('button', { name: '创建' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(runtime.createHubCronJob).toHaveBeenCalledWith({
      profile: 'studio',
      payload: { name: '站会', schedule, prompt: '整理今天的进度', deliver: 'local' },
    });
    expect(c.refreshInfo).toHaveBeenCalledOnce();
  });

  it('runs a paused routine once without resuming when the dedicated bridge exists', async () => {
    const runtime = {
      ...cronBridge(),
      getHubCronJob: vi.fn(async () => ({
        id: 'Digest',
        name: 'Morning digest',
        prompt: 'Summarize my notes',
        schedule: { kind: 'cron', expr: '30 9 * * *', display: 'Daily 09:30' },
        enabled: false,
        canRunOncePaused: true,
      })),
      runOncePausedHubCronJob: vi.fn().mockResolvedValue({ id: 'Digest', enabled: false }),
    };
    vi.stubGlobal('electronAPI', { oriaCoreRuntime: runtime });
    const c = controller([routine('Digest')]);
    render(<BotInfoDrawer language="en" controller={c} onClose={vi.fn()} />);
    fireEvent.click(section('Recent activity').getByRole('button', { name: 'Digest' }));
    fireEvent.click(
      within(document.querySelector<HTMLElement>('[data-routine-lifecycle-row]')!).getByRole(
        'button',
        { name: 'Digest' }
      )
    );
    const dialog = within(screen.getByRole('dialog'));
    const once = await dialog.findByRole('button', { name: 'Run once (keep paused)' });
    fireEvent.click(once);
    expect(runtime.runOncePausedHubCronJob).not.toHaveBeenCalled();
    expect(screen.getByText(/The schedule is not resumed/)).toBeTruthy();
    fireEvent.click(dialog.getByRole('button', { name: 'Run once, keep paused' }));
    await waitFor(() => expect(c.refreshInfo).toHaveBeenCalledOnce());
    expect(runtime.runOncePausedHubCronJob).toHaveBeenCalledExactlyOnceWith({
      profile: 'studio',
      id: 'Digest',
    });
    expect(runtime.triggerHubCronJob).not.toHaveBeenCalled();
    expect(dialog.getByText(/the schedule was not resumed and it stays paused/)).toBeTruthy();
  });

  it('never offers a paused run when the run-once-paused bridge is unavailable', async () => {
    const runtime = cronBridge();
    vi.stubGlobal('electronAPI', { oriaCoreRuntime: runtime });
    const c = controller([routine('Digest')]);
    render(<BotInfoDrawer language="en" controller={c} onClose={vi.fn()} />);
    fireEvent.click(section('Recent activity').getByRole('button', { name: 'Digest' }));
    fireEvent.click(
      within(document.querySelector<HTMLElement>('[data-routine-lifecycle-row]')!).getByRole(
        'button',
        { name: 'Digest' }
      )
    );
    const dialog = within(screen.getByRole('dialog'));
    expect(await dialog.findByDisplayValue('Morning digest')).toBeTruthy();
    expect(dialog.queryByRole('button', { name: 'Run once (keep paused)' })).toBeNull();
    expect(dialog.queryByRole('button', { name: 'Run once, keep paused' })).toBeNull();
    expect(runtime.runOncePausedHubCronJob).toBeUndefined();
    expect(runtime.triggerHubCronJob).not.toHaveBeenCalled();
  });

  it('inspects a routine, saves a partial edit, triggers a run and confirms deletion', async () => {
    const runtime = cronBridge();
    vi.stubGlobal('electronAPI', { oriaCoreRuntime: runtime });
    const c = controller([routine('Digest')]);
    render(<BotInfoDrawer language="en" controller={c} onClose={vi.fn()} />);
    fireEvent.click(section('Recent activity').getByRole('button', { name: 'Digest' }));
    async function inspect() {
      fireEvent.click(
        within(document.querySelector<HTMLElement>('[data-routine-lifecycle-row]')!).getByRole(
          'button',
          { name: 'Digest' }
        )
      );
      const dialog = within(screen.getByRole('dialog'));
      expect(await dialog.findByDisplayValue('Morning digest')).toBeTruthy();
      expect(dialog.getByDisplayValue('Summarize my notes')).toBeTruthy();
      expect(
        dialog.getByRole('button', { name: 'Weekdays at 09:30' }).getAttribute('aria-pressed')
      ).toBe('true');
      return dialog;
    }
    let dialog = await inspect();
    expect(runtime.getHubCronJob).toHaveBeenCalledWith({ profile: 'studio', name: 'Digest' });
    fireEvent.change(dialog.getByRole('textbox', { name: 'Prompt' }), {
      target: { value: 'Summarize new reports' },
    });
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(runtime.updateHubCronJob).toHaveBeenCalledWith({
      profile: 'studio',
      id: 'Digest',
      updates: { prompt: 'Summarize new reports' },
    });
    dialog = await inspect();
    fireEvent.click(dialog.getByRole('button', { name: 'Run now' }));
    expect(runtime.triggerHubCronJob).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole('button', { name: 'Run now' }));
    await waitFor(() => expect(c.refreshInfo).toHaveBeenCalledTimes(2));
    expect(runtime.triggerHubCronJob).toHaveBeenCalledWith({ profile: 'studio', id: 'Digest' });
    fireEvent.click(dialog.getByRole('button', { name: 'Delete' }));
    expect(runtime.deleteHubCronJob).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole('button', { name: 'Confirm delete' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(runtime.deleteHubCronJob).toHaveBeenCalledWith({ profile: 'studio', id: 'Digest' });
    expect(c.refreshInfo).toHaveBeenCalledTimes(3);
  });

  it('keeps the draft available for retry after a failed save', async () => {
    const runtime = cronBridge();
    runtime.createHubCronJob.mockRejectedValueOnce(new Error('Offline'));
    vi.stubGlobal('electronAPI', { oriaCoreRuntime: runtime });
    const c = controller();
    function CreateRoutine() {
      const [open, setOpen] = useState(true);
      return (
        open && (
          <BotRoutineModal
            routineId={null}
            profile="studio"
            language="en"
            onClose={() => setOpen(false)}
            onChanged={c.refreshInfo!}
          />
        )
      );
    }
    render(<CreateRoutine />);
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByRole('textbox', { name: 'Prompt' }), {
      target: { value: 'Run the checks' },
    });
    fireEvent.click(dialog.getByRole('button', { name: 'Create' }));
    expect(await dialog.findByRole('alert')).toBeTruthy();
    expect(dialog.getByDisplayValue('Run the checks')).toBeTruthy();
    expect(c.refreshInfo).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(c.refreshInfo).toHaveBeenCalledOnce();
  });

  it('reloads the selected profile from the real shell controller after creation', async () => {
    const jobs: { id: string; name: string }[] = [];
    const runtime = {
      ...cronBridge(),
      listProfiles: vi.fn(async () => ['studio']),
      listSessions: vi.fn(async () => []),
      getProfileCatalog: vi.fn(async () => ({ profiles: [{ profile: 'studio', name: 'Studio' }] })),
      onEvent: vi.fn(() => () => {}),
      listHubCronJobs: vi.fn(async () => [...jobs]),
      createHubCronJob: vi.fn(async ({ payload }: { payload: { name: string } }) => {
        const job = { id: 'created', name: payload.name };
        jobs.push(job);
        return job;
      }),
    };
    vi.stubGlobal('electronAPI', { oriaCore: runtime, oriaCoreRuntime: runtime });
    function ShellDrawer() {
      const c = useBotShell('en', 'tasks');
      const [open, setOpen] = useState(true);
      return (
        <>
          <BotInfoDrawer language="en" controller={c} onClose={vi.fn()} />
          {open && c.selectedBot && (
            <BotRoutineModal
              routineId={null}
              profile={c.selectedBot.profile}
              language="en"
              onClose={() => setOpen(false)}
              onChanged={c.refreshInfo!}
            />
          )}
        </>
      );
    }
    render(<ShellDrawer />);
    await screen.findByRole('dialog', { name: 'New routine' });
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByRole('textbox', { name: 'Name' }), {
      target: { value: 'Proofread' },
    });
    fireEvent.change(dialog.getByRole('textbox', { name: 'Prompt' }), {
      target: { value: 'Review my notes' },
    });
    fireEvent.click(dialog.getByRole('button', { name: 'Create' }));
    expect(
      await section('Recent activity').findByRole('button', { name: 'Proofread' })
    ).toBeTruthy();
    expect(runtime.listHubCronJobs).toHaveBeenLastCalledWith({ profile: 'studio' });
    expect(runtime.listProfiles).toHaveBeenCalledOnce();
  });
});

const stamp = (day: number) => Date.UTC(2026, 11, day, 9);
function task(id: string, extra: Partial<BotTaskRecord> = {}): BotTaskRecord {
  return {
    id,
    title: id,
    botId: 'studio',
    prompt: 'Check the report',
    status: 'running',
    tier: 'long',
    backend: 'codex-cli',
    createdAt: stamp(1),
    updatedAt: stamp(1),
    retryCount: 0,
    eventSeq: 1,
    approvals: [],
    budget: { maxDurationMs: 60000, maxRetries: 1, checkpointIntervalMs: 1000 },
    tokenUsage: { input: 0, output: 0, total: 0 },
    ...extra,
  };
}
function activityFixture() {
  const tasks = [
    task('Overnight report', {
      status: 'awaiting_approval',
      approvals: [
        {
          id: 'publish',
          kind: 'publish',
          risk: 'normal',
          summary: 'Publish report?',
          requestedAt: stamp(1),
        },
      ],
    }),
    task('Proofread draft', {
      status: 'completed',
      updatedAt: stamp(4),
      delivery: {
        summary: 'Revised copy',
        deliveredAt: stamp(4),
        artifacts: [],
        durationMs: 3000,
        acknowledgedAt: null,
        pendingApprovals: [],
        tokenUsage: { input: 0, output: 0, total: 0 },
      },
    }),
  ];
  const c = controller(
    [
      routine('Daily backup', {
        updatedAt: new Date(stamp(2)).toISOString(),
        lastError: 'Disk full',
      }),
      routine('Continuous sync', { state: 'running' }),
    ],
    [
      message('turn-2', {
        timestamp: new Date(stamp(3)).toISOString(),
        toolSteps: [
          { id: 'search', name: 'web_search', status: 'running', summary: 'Find source material' },
        ],
      }),
    ]
  );
  const ledger = {
    tasks,
    unacknowledgedCount: 2,
    resolveApproval: vi.fn(async () => {}),
    loadEvents: vi.fn(async () => []),
  } as unknown as BotTasksController;
  return { c, ledger };
}

describe('recent activity', () => {
  it('pins pending approvals and projects only this Bot’s tasks and monitored routines', () => {
    const { c, ledger } = activityFixture();
    const rows = projectBotActivityFeed(c, [
      ...ledger.tasks,
      task('Other Bot', { botId: 'other' }),
    ]);
    expect(rows).toHaveLength(4);
    expect(rows[0].title).toBe('Overnight report');
    expect(rows.map((row) => [row.source, row.status, row.title])).toEqual([
      ['task', 'awaiting_approval', 'Overnight report'],
      ['task', 'delivered', 'Proofread draft'],
      ['routine', 'failed', 'Daily backup'],
      ['routine', 'running', 'Continuous sync'],
    ]);
  });

  it('ignores streaming and settled tools and excludes tasks from a sibling room', () => {
    const c = controller([routine('Sync', { state: 'running' })]);
    c.allCards = [{ ...c.selectedBot!, id: 'room-card', kind: 'group', sessionId: 'room-thread' }];
    c.thread.draftTurnId = 'turn-1';
    c.thread.draftToolSteps = [{ id: 'step', name: 'edit_file', status: 'running' }];
    const roomJobs = [
      task('Room job', { groupId: 'room-thread' }),
      task('Legacy room job', { sessionId: 'room-thread' }),
    ];
    expect(projectBotActivityFeed(c, roomJobs)).toMatchObject([
      { source: 'routine', status: 'running', title: 'Sync' },
    ]);
    c.thread.messages = [
      message('settled', {
        turnId: 'turn-1',
        timestamp: new Date(stamp(1)).toISOString(),
        toolSteps: [
          { id: 'step', name: 'edit_file', status: 'error', summary: 'File is read-only' },
        ],
      }),
    ];
    expect(projectBotActivityFeed(c, [])).toMatchObject([{ source: 'routine', title: 'Sync' }]);
    c.selectedBot = c.allCards[0];
    const room = projectBotActivityFeed(c, roomJobs);
    expect(room.filter((row) => row.source === 'routine')).toHaveLength(0);
    expect(room.filter((row) => row.source === 'task')).toHaveLength(2);
  });

  it.each([
    ['批准这一步', 'approved'],
    ['拒绝这一步', 'rejected'],
  ] as const)('resolves %s directly from a pinned row', async (label, decision) => {
    const { c, ledger } = activityFixture();
    render(
      <BotInfoDrawer language="zh" controller={c} tasksController={ledger} onClose={vi.fn()} />
    );
    const activity = section('近期活动');
    fireEvent.click(activity.getByRole('button', { name: /Overnight report/ }));
    fireEvent.click(activity.getByRole('button', { name: label }));
    await waitFor(() =>
      expect(ledger.resolveApproval).toHaveBeenCalledWith(
        'Overnight report',
        'publish',
        decision,
        ...(decision === 'rejected' ? [{ onReject: 'resume' }] : [])
      )
    );
  });

  it('toggles full activity details without a hover tooltip', () => {
    const { c, ledger } = activityFixture();
    render(
      <BotInfoDrawer language="zh" controller={c} tasksController={ledger} onClose={vi.fn()} />
    );
    const activity = section('近期活动');
    const row = activity.getByRole('button', { name: /Proofread draft/ });
    expect(row.getAttribute('aria-expanded')).toBe('false');
    expect(activity.queryByText('Revised copy')).toBeNull();
    expect(activity.queryByTitle('Revised copy')).toBeNull();
    fireEvent.click(row);
    expect(row.getAttribute('aria-expanded')).toBe('true');
    expect(activity.getByText(/Revised copy/)).toBeTruthy();
    fireEvent.click(row);
    expect(activity.queryByText('Revised copy')).toBeNull();
  });

  it('folds three rows, then combines search with status and restores the collapsed rail', () => {
    const { c, ledger } = activityFixture();
    render(
      <BotInfoDrawer language="zh" controller={c} tasksController={ledger} onClose={vi.fn()} />
    );
    const activity = section('近期活动');
    expect(activity.getAllByRole('listitem')).toHaveLength(3);
    expect(activity.queryByRole('searchbox')).toBeNull();
    fireEvent.click(activity.getByRole('button', { name: /显示更多/ }));
    expect(activity.getAllByRole('listitem')).toHaveLength(4);
    const search = activity.getByRole('searchbox', { name: '搜索活动' });
    fireEvent.click(activity.getByRole('button', { name: '运行中' }));
    expect(activity.getAllByRole('listitem')).toHaveLength(1);
    expect(activity.getByText('Continuous sync')).toBeTruthy();
    expect(activity.queryByText('网页搜索')).toBeNull();
    fireEvent.click(activity.getByRole('button', { name: '异常' }));
    expect(activity.getByText('Daily backup')).toBeTruthy();
    fireEvent.change(search, { target: { value: 'No matching record' } });
    expect(activity.queryAllByRole('listitem')).toHaveLength(0);
    fireEvent.click(activity.getByRole('button', { name: '全部' }));
    fireEvent.change(search, { target: { value: 'pRoOfReAd' } });
    expect(activity.getAllByRole('listitem')).toHaveLength(1);
    expect(activity.getByText('Proofread draft')).toBeTruthy();
    fireEvent.click(activity.getByRole('button', { name: '收起' }));
    expect(activity.queryByRole('searchbox')).toBeNull();
    expect(activity.getAllByRole('listitem')).toHaveLength(3);
  });
});

describe('outputs', () => {
  it('recognizes reference links, extensionless files and escaped spaces while ignoring code examples and web URLs', () => {
    const text = [
      '[Guide][doc] and [License](LICENSE) and [Build](file:///project/Makefile)',
      '',
      '[doc]: docs/Review%20guide.md',
      '',
      '`[example](ignore.txt)` and [remote](//example.org/file.pdf) and [web](https://example.org/file.pdf)',
    ].join('\n');
    expect(collectBotOutputPaths([message('a', { text })], '/project')).toEqual([
      '/project/docs/Review guide.md',
      '/project/LICENSE',
      '/project/Makefile',
    ]);
  });

  it('deduplicates newest first, folds after three, and reveals the actual file in the owning session', () => {
    const reveal = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('electronAPI', { showItemInFolder: reveal });
    const c = controller(
      [],
      [
        message('first', {
          artifactPaths: ['/project/notes.md', '/project/old.csv'],
          text: '[External](https://example.org/report.pdf)',
        }),
        message('second', {
          artifactPaths: ['/project/report.pdf', '/project/notes.md'],
          text: '[Chart](charts/plot.png) and [Report](file:///project/report.pdf)',
        }),
      ]
    );
    render(<BotInfoDrawer language="zh" controller={c} onClose={vi.fn()} />);
    const files = section('输出内容');
    const shownPaths = () =>
      files.getAllByRole('listitem').map(
        (row) =>
          within(row).getByRole('button', {
            name: /\.(pdf|md|png|csv)$/i,
            description: /^\/project\//,
          }).title
      );
    expect(shownPaths()).toEqual([
      '/project/report.pdf',
      '/project/notes.md',
      '/project/charts/plot.png',
    ]);
    expect(files.queryByText('old.csv')).toBeNull();
    fireEvent.click(files.getByRole('button', { name: /显示更多/ }));
    expect(shownPaths()).toEqual([
      '/project/report.pdf',
      '/project/notes.md',
      '/project/charts/plot.png',
      '/project/old.csv',
    ]);
    fireEvent.click(files.getByRole('button', { name: '在文件夹中显示: plot.png' }));
    expect(reveal).toHaveBeenCalledWith('/project/charts/plot.png', 'studio-session');
    fireEvent.click(files.getByRole('button', { name: '收起' }));
    expect(shownPaths()).toHaveLength(3);
  });
});

describe('drawer disclosures', () => {
  it('routes memory management to the shared Memory Starmap without legacy disclosures', () => {
    const c = controller();
    c.drawerTab = 'settings';
    c.info.memories = [{ source: 'profile', title: 'Tone', body: 'Concise' }];
    c.archives = ['a', 'b'].map((sessionId) => ({ sessionId })) as BotShellController['archives'];
    render(<BotInfoDrawer language="en" controller={c} onClose={vi.fn()} />);
    expect(screen.getByText('Memories · Managed in Memory Starmap')).toBeTruthy();
    expect(screen.queryByText('Memory', { selector: 'summary' })).toBeNull();
    expect(screen.queryByText('Archives')).toBeNull();
  });

  it('keeps two device rows visible and discloses additional rows on demand', () => {
    render(
      <BotDeviceRows zh>
        <div>此电脑</div>
        <div>构建机</div>
        <div>测试机</div>
      </BotDeviceRows>
    );
    const devices = within(screen.getByRole('group', { name: '设备' }));
    expect(devices.getByText('构建机')).toBeTruthy();
    expect(devices.queryByText('测试机')).toBeNull();
    fireEvent.click(devices.getByRole('button', { name: '展开显示' }));
    expect(devices.getByText('测试机')).toBeTruthy();
    fireEvent.click(devices.getByRole('button', { name: '收起' }));
    expect(devices.queryByText('测试机')).toBeNull();
  });
});
