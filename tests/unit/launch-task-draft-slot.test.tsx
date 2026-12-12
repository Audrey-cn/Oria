import { LazyBotRoutineModal } from '../../src/modules/bot-shell/components/LazyBotRoutineModal';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useAppStore } from '../../src/stores/useAppStore';
import { LAUNCH_TASK_SETUP_PROMPT } from '../../src/shared/ui/LaunchTaskDraftNotice';
import { LaunchTaskDraftSlot } from '../../src/shared/ui/LaunchTaskDraftSlot';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useAppStore.setState({ pendingLaunchTask: null });
});

const dailyPreset =
  '帮我创建一个每天早上 09:00 的「每日早报」定时巡检任务，汇总今日重点并推送简报。';

function installRoutineApi() {
  const runtime = {
    createHubCronJob: vi.fn().mockResolvedValue({ id: 'new-id' }),
    getCronDeliveryTargets: vi.fn(async () => [
      { id: 'local', name: '仅本地', homeTargetSet: true },
      { id: 'team', name: '筹备群', homeTargetSet: true },
    ]),
    getAutomationBlueprints: vi.fn(async () => ({ blueprints: [] })),
    getTerminalBackends: vi.fn(async () => ({ backends: [] })),
  };
  vi.stubGlobal('electronAPI', { oriaCoreRuntime: runtime, oriaCore: runtime });
  return runtime;
}

describe('starter draft handoff', () => {
  const task = { space: 'bots', routineId: 'daily-brief', prompt: '整理每日早报' } as const;
  it.each(['', '我的草稿'])(
    'asks before merging a draft with attachments and text "%s"',
    (draft) => {
      useAppStore.setState({ pendingLaunchTask: task });
      const onChange = vi.fn();
      const props = {
        SetupModal: LazyBotRoutineModal,
        draft,
        onChange,
        language: 'zh',
        active: true,
        hasAttachments: true,
      };
      const view = render(<LaunchTaskDraftSlot {...props} space="workbench" />);
      expect(useAppStore.getState().pendingLaunchTask).toEqual(task);
      view.rerender(<LaunchTaskDraftSlot {...props} space="bots" />);
      expect(onChange).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: '保留原稿' }));
      expect(onChange).not.toHaveBeenCalled();
      expect(useAppStore.getState().pendingLaunchTask).toBeNull();
      expect(screen.queryByRole('status')).toBeNull();
    }
  );

  it('appends once to the current draft only after explicit confirmation', () => {
    useAppStore.setState({ pendingLaunchTask: task });
    const onChange = vi.fn();
    const props = {
      SetupModal: LazyBotRoutineModal,
      onChange,
      language: 'zh',
      hasAttachments: false,
      space: task.space,
    };
    const view = render(<LaunchTaskDraftSlot {...props} active={false} draft="原稿" />);
    expect(useAppStore.getState().pendingLaunchTask).toEqual(task);
    view.rerender(<LaunchTaskDraftSlot {...props} active draft="原稿" />);
    view.rerender(<LaunchTaskDraftSlot {...props} active draft="原稿改过了" />);
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '追加到草稿' }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith('原稿改过了\n\n整理每日早报');
  });

  it('offers the schedule setup action on an exact preset match and lazy-opens it', async () => {
    const runtime = installRoutineApi();
    const onChange = vi.fn();
    const controlled = { text: '' };
    const props = {
      SetupModal: LazyBotRoutineModal,
      onChange: (text: string) => {
        controlled.text = text;
        onChange(text);
      },
      language: 'zh',
      active: true,
      hasAttachments: false,
      space: 'workbench' as const,
      profile: 'research',
    };
    const view = render(<LaunchTaskDraftSlot {...props} draft={controlled.text} />);
    useAppStore.setState({
      pendingLaunchTask: { space: 'workbench', routineId: 'daily-brief', prompt: dailyPreset },
    });
    view.rerender(<LaunchTaskDraftSlot {...props} draft={controlled.text} />);
    expect(onChange).toHaveBeenCalledExactlyOnceWith(dailyPreset);
    // A preset inside a longer draft never shows the setup action.
    controlled.text = `请帮我看看\n${dailyPreset}`;
    view.rerender(<LaunchTaskDraftSlot {...props} draft={controlled.text} />);
    expect(screen.queryByRole('button', { name: '设置时间和收件人' })).toBeNull();
    controlled.text = dailyPreset;
    view.rerender(<LaunchTaskDraftSlot {...props} draft={controlled.text} />);
    expect(screen.getByRole('button', { name: '设置时间和收件人' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '设置时间和收件人' }));
    expect(onChange).not.toHaveBeenCalledWith('');
    const dialog = within(await screen.findByRole('dialog'));
    expect((dialog.getByRole('textbox', { name: '提示词' }) as HTMLTextAreaElement).value).toBe(
      LAUNCH_TASK_SETUP_PROMPT.zh
    );
    expect(
      (dialog.getByRole('textbox', { name: '提示词' }) as HTMLTextAreaElement).value
    ).not.toContain('创建');
    fireEvent.click(dialog.getByRole('button', { name: '创建' }));
    await waitFor(() =>
      expect(runtime.createHubCronJob).toHaveBeenCalledWith({
        profile: 'research',
        payload: {
          name: '每日早报',
          prompt: LAUNCH_TASK_SETUP_PROMPT.zh,
          schedule: '0 9 * * *',
          deliver: 'local',
        },
      })
    );
    expect(runtime.createHubCronJob).toHaveBeenCalledOnce();
    expect(onChange).toHaveBeenLastCalledWith('');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('keeps a manually edited preset instead of clearing it and blocks duplicate creates', async () => {
    const runtime = installRoutineApi();
    let finishCreate!: (job: object) => void;
    runtime.createHubCronJob.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishCreate = resolve;
        })
    );
    const onChange = vi.fn();
    const controlled = { text: '' };
    const props = {
      SetupModal: LazyBotRoutineModal,
      onChange: (text: string) => {
        controlled.text = text;
        onChange(text);
      },
      language: 'zh',
      active: true,
      hasAttachments: false,
      space: 'workbench' as const,
    };
    const view = render(<LaunchTaskDraftSlot {...props} draft={controlled.text} />);
    useAppStore.setState({
      pendingLaunchTask: { space: 'workbench', routineId: 'daily-brief', prompt: dailyPreset },
    });
    view.rerender(<LaunchTaskDraftSlot {...props} draft={controlled.text} />);
    controlled.text = `${dailyPreset} 另外只看安全相关。`;
    view.rerender(<LaunchTaskDraftSlot {...props} draft={controlled.text} />);
    expect(screen.queryByRole('button', { name: '设置时间和收件人' })).toBeNull();
    // Restore the untouched preset to open the dialog once.
    controlled.text = dailyPreset;
    view.rerender(<LaunchTaskDraftSlot {...props} draft={controlled.text} />);
    fireEvent.click(screen.getByRole('button', { name: '设置时间和收件人' }));
    expect(onChange).not.toHaveBeenCalledWith('');
    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.click(dialog.getByRole('button', { name: '创建' }));
    fireEvent.click(dialog.getByRole('button', { name: '创建' }));
    expect(runtime.createHubCronJob).toHaveBeenCalledOnce();
    // A manual composer edit while the dialog is open must not be cleared again.
    controlled.text = `${dailyPreset}（手改）`;
    view.rerender(<LaunchTaskDraftSlot {...props} draft={controlled.text} />);
    expect(onChange).not.toHaveBeenCalledWith('');
    finishCreate({});
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onChange).not.toHaveBeenCalledWith('');
    expect(runtime.createHubCronJob).toHaveBeenCalledOnce();
  });

  it('never clears text or attachments when the dialog is cancelled', async () => {
    installRoutineApi();
    const onChange = vi.fn();
    const controlled = { text: '' };
    const props = {
      SetupModal: LazyBotRoutineModal,
      onChange: (text: string) => {
        controlled.text = text;
        onChange(text);
      },
      language: 'zh',
      active: true,
      hasAttachments: false,
      space: 'workbench' as const,
    };
    const view = render(<LaunchTaskDraftSlot {...props} draft={controlled.text} />);
    useAppStore.setState({
      pendingLaunchTask: { space: 'workbench', routineId: 'daily-brief', prompt: dailyPreset },
    });
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(dailyPreset));
    view.rerender(<LaunchTaskDraftSlot {...props} draft={controlled.text} />);
    expect(screen.getByRole('button', { name: '设置时间和收件人' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '设置时间和收件人' }));
    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.click(dialog.getByRole('button', { name: /关闭|Close/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onChange).not.toHaveBeenCalledWith('');
    expect(controlled.text).toBe(dailyPreset);
    expect(screen.getByRole('button', { name: '设置时间和收件人' })).toBeTruthy();
    expect(runtimeCreateCount()).toBe(0);
  });

  it('keeps the preset text intact when attachments make it a conflict', () => {
    installRoutineApi();
    useAppStore.setState({
      pendingLaunchTask: { space: 'workbench', routineId: 'daily-brief', prompt: dailyPreset },
    });
    const onChange = vi.fn();
    render(
      <LaunchTaskDraftSlot
        SetupModal={LazyBotRoutineModal}
        onChange={onChange}
        language="zh"
        active
        hasAttachments
        space="workbench"
        draft={dailyPreset}
      />
    );
    expect(screen.queryByRole('button', { name: '设置时间和收件人' })).toBeNull();
    // Conflict flow with attachments still keeps the original draft intact.
    fireEvent.click(screen.getByRole('button', { name: '保留原稿' }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

function runtimeCreateCount(): number {
  const api = window.electronAPI as unknown as {
    oriaCore?: { createHubCronJob?: unknown };
    oriaCoreRuntime?: { createHubCronJob?: unknown };
  };
  const create = (api.oriaCoreRuntime?.createHubCronJob ?? api.oriaCore?.createHubCronJob) as
    { mock?: { calls: unknown[] } } | undefined;
  return create?.mock?.calls.length ?? 0;
}
