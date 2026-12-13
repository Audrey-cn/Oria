import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { OnboardingWizard } from '../../src/Onboarding';
import { OriaCoreImportSettings } from '../../src/modules/oria-shell/components/OriaCoreInitialization';
import { useAppStore } from '../../src/stores/useAppStore';
import { resetOriaCoreImportResultForTests } from '../../src/modules/oria-shell/model/oriaCoreImportResultStore';

afterEach(() => {
  cleanup();
  resetOriaCoreImportResultForTests();
});

it('imports detected external sources without a native source and reports the result', async () => {
  const migrate = vi.fn().mockResolvedValue({
    imported: 4,
    duplicates: 2,
    memoriesDistilled: 3,
    redactedSecretCount: 1,
  });
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      oriaCoreInitialization: {
        status: async () => ({ initialized: true, busy: false, sourceAvailable: false }),
        initialize: vi.fn(),
        onProgress: () => () => {},
      },
      workspaceMigration: {
        scan: async () => [
          {
            id: 'cursor',
            label: 'Cursor',
            detected: true,
            configCount: 3,
            historyFileCount: 12,
            memoryCount: 8,
            skillCount: 5,
            redactedSecretCount: 1,
          },
        ],
        import: migrate,
      },
    },
  });
  render(<OriaCoreImportSettings language="zh" />);
  expect(await screen.findByText(/配置 3 · 会话 12 · 记忆 8 · 技能 5/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '导入所选数据' }));
  await waitFor(() =>
    expect(migrate).toHaveBeenCalledWith({
      sourceIds: ['cursor'],
      categories: ['config', 'history', 'memories'],
    })
  );
  expect((await screen.findByRole('status')).textContent).toContain('提炼记忆 3');
});

it('onboarding imports detected tools from Step 2 and stays open to show results', async () => {
  const migrate = vi.fn().mockResolvedValue({
    imported: 7,
    duplicates: 1,
    memoriesDistilled: 2,
    redactedSecretCount: 3,
  });
  const onClose = vi.fn();
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      workspaceMigration: {
        scan: async () => [
          {
            id: 'cursor',
            label: 'Cursor',
            detected: true,
            configCount: 3,
            historyFileCount: 12,
            memoryCount: 8,
            skillCount: 5,
            redactedSecretCount: 1,
          },
        ],
        import: migrate,
      },
    },
  });
  useAppStore.getState().updateSettings({ language: 'zh' });
  await act(async () => {
    render(<OnboardingWizard mode="live" onClose={onClose} />);
  });
  expect(screen.getByRole('heading', { name: '认识 Oria' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '下一步' }));
  fireEvent.click(await screen.findByRole('button', { name: '选择要带入的资料' }));
  const sourceGroup = screen.getByRole('group', { name: '来源' });
  const categoryGroup = screen.getByRole('group', { name: '资料类别' });
  fireEvent.click(within(sourceGroup).getByRole('checkbox', { name: /Cursor/ }));
  fireEvent.click(within(categoryGroup).getByRole('checkbox', { name: /配置/ }));
  fireEvent.click(within(categoryGroup).getByRole('checkbox', { name: /历史对话/ }));
  fireEvent.click(within(categoryGroup).getByRole('checkbox', { name: /记忆/ }));
  fireEvent.click(within(categoryGroup).getByRole('checkbox', { name: /任务与技能/ }));
  fireEvent.click(screen.getByRole('button', { name: '导入所选内容' }));
  await waitFor(() =>
    expect(migrate).toHaveBeenCalledWith({
      sourceIds: ['cursor'],
      categories: ['config', 'history', 'memories', 'tasks'],
    })
  );
  expect(await screen.findByText(/已导入 7 项/)).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
});

it('imports both selected native and external sources with the chosen categories', async () => {
  const initialize = vi.fn().mockResolvedValue({ ok: true });
  const migrate = vi.fn().mockResolvedValue({
    imported: 1,
    duplicates: 0,
    memoriesDistilled: 0,
    redactedSecretCount: 0,
  });
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      oriaCoreInitialization: {
        status: async () => ({ initialized: true, busy: false, sourceAvailable: true }),
        initialize,
        onProgress: () => () => {},
      },
      workspaceMigration: {
        scan: async () => [
          {
            id: 'cursor',
            label: 'Cursor',
            detected: true,
            configCount: 1,
            historyFileCount: 0,
            memoryCount: 0,
            skillCount: 0,
            redactedSecretCount: 0,
          },
        ],
        import: migrate,
      },
    },
  });
  render(<OriaCoreImportSettings language="zh" />);
  fireEvent.click(await screen.findByRole('checkbox', { name: /Cursor/ }));
  fireEvent.click(screen.getByRole('checkbox', { name: /历史会话/ }));
  fireEvent.click(screen.getByRole('checkbox', { name: /任务与技能/ }));
  fireEvent.click(screen.getByRole('button', { name: '导入所选数据' }));
  await waitFor(() =>
    expect(migrate).toHaveBeenCalledWith({
      sourceIds: ['cursor'],
      categories: ['config', 'memories', 'tasks'],
    })
  );
  expect(initialize).toHaveBeenCalledWith({
    mode: 'import',
    config: true,
    history: false,
    memories: true,
    cron: true,
    credentials: false,
    extensions: false,
    reimport: true,
  });
  expect(await screen.findByText(/已导入 1 项/)).toBeTruthy();
});
