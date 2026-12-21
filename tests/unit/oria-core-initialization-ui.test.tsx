import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  OriaCoreInitializationGate,
  OriaCoreImportSettings,
} from '../../src/modules/oria-shell/components/OriaCoreInitialization';
import {
  getOriaCoreImportResult,
  importFailureErrorKey,
  resetOriaCoreImportResultForTests,
} from '../../src/modules/oria-shell/model/oriaCoreImportResultStore';
import { en } from '../../src/shared/i18n/locales/en';
import { zh } from '../../src/shared/i18n/locales/zh';
afterEach(cleanup);
beforeEach(() => resetOriaCoreImportResultForTests());
function bridge(initialized = false, onboardingPending?: boolean) {
  const listeners = new Set<(progress: unknown) => void>();
  const api = {
    status: vi.fn(async () => ({
      initialized,
      sourceAvailable: true,
      busy: false,
      onboardingPending,
    })),
    initialize: vi.fn(async () => ({ ok: true })),
    cancel: vi.fn(async () => ({ ok: true, cancelled: true })),
    onProgress: vi.fn((listener: (progress: unknown) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
  };
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { oriaCoreInitialization: api },
  });
  return Object.assign(api, {
    emitProgress: (progress: unknown) => {
      for (const listener of listeners) listener(progress);
    },
  });
}
describe('Hermes first-run selection', () => {
  it.each([
    [false, '1', 'workspace'],
    [true, null, 'resume setup'],
    [undefined, '1', 'resume setup'],
  ] as const)(
    'honors the saved checkpoint %s when renderer storage contains %s',
    async (pending, legacy, expected) => {
      const api = bridge(true, pending);
      const key = 'oria:onboarding-completion-pending';
      if (legacy) localStorage.setItem(key, legacy);
      try {
        render(
          <OriaCoreInitializationGate renderFirstRun={() => <div>resume setup</div>}>
            <div>workspace</div>
          </OriaCoreInitializationGate>
        );
        await screen.findByText(expected);
        expect(api.initialize).not.toHaveBeenCalled();
      } finally {
        localStorage.removeItem(key);
      }
    }
  );
  it('holds children until fresh start succeeds and defaults credentials off', async () => {
    const api = bridge();
    render(
      <OriaCoreInitializationGate language="zh">
        <div>workspace</div>
      </OriaCoreInitializationGate>
    );
    expect(screen.queryByText('workspace')).toBeNull();
    await screen.findByText('导入已有 Oria Core 数据');
    expect((screen.getByLabelText(/静态 API 凭据/) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByText('全新开始'));
    await screen.findByText('workspace');
    expect(api.initialize).toHaveBeenCalledWith({ mode: 'fresh' });
  });
  it('stays gated on failure and supports retry without leaking raw errors', async () => {
    const api = bridge();
    api.initialize.mockRejectedValueOnce(new Error('secret native path'));
    render(
      <OriaCoreInitializationGate language="zh">
        <div>workspace</div>
      </OriaCoreInitializationGate>
    );
    fireEvent.click(await screen.findByText('导入已有 Oria Core 数据'));
    await screen.findByRole('alert');
    expect(screen.queryByText('workspace')).toBeNull();
    expect(document.body.textContent).not.toContain('secret native path');
    fireEvent.click(screen.getByText('导入已有 Oria Core 数据'));
    await screen.findByText('workspace');
    expect(api.initialize).toHaveBeenLastCalledWith({
      mode: 'import',
      credentials: false,
      extensions: false,
      config: true,
      history: true,
      memories: true,
      cron: false,
    });
  });
  it('shows retry in settings with no permanent workspace button', async () => {
    bridge();
    render(<OriaCoreImportSettings language="zh" />);
    await waitFor(() => expect(screen.getByText('导入已有 Oria Core 数据')).toBeTruthy());
  });
});

it('shows a partial-history report before entering workspace', async () => {
  const api = bridge();
  api.initialize.mockResolvedValue({
    ok: true,
    report: {
      copiedFiles: 2,
      archivedFiles: 1,
      omittedCategories: ['oauth'],
      history: {
        importedSessions: 3,
        skippedSessions: 1,
        conflictSessions: 0,
        completeness: 'partial',
      },
    },
  } as any);
  render(
    <OriaCoreInitializationGate language="zh">
      <div>workspace</div>
    </OriaCoreInitializationGate>
  );
  fireEvent.click(await screen.findByText('导入已有 Oria Core 数据'));
  await screen.findByText(/部分历史字段未恢复/);
  expect(screen.queryByText('workspace')).toBeNull();
  fireEvent.click(screen.getByText('完成'));
  await screen.findByText('workspace');
});

it('settings explicitly requests offline reimport', async () => {
  const api = bridge(true);
  render(<OriaCoreImportSettings language="zh" />);
  fireEvent.click(await screen.findByText('导入已有 Oria Core 数据'));
  await waitFor(() =>
    expect(api.initialize).toHaveBeenCalledWith({
      mode: 'import',
      credentials: false,
      extensions: false,
      config: true,
      history: true,
      memories: true,
      cron: false,
      reimport: true,
    })
  );
});

it('shows a language-neutral diagnostic line under the import error', async () => {
  const api = bridge();
  api.initialize.mockResolvedValueOnce({
    ok: false,
    code: 'IMPORT_FAILED',
    error: '导入未完成。请检查源目录、兼容性和可用空间后重试。',
    diagnostic: { stage: 'copy', reason: 'UNSAFE_PATH', entry: 'memories' },
  } as never);
  render(
    <OriaCoreInitializationGate language="zh">
      <div>workspace</div>
    </OriaCoreInitializationGate>
  );
  fireEvent.click(await screen.findByText('导入已有 Oria Core 数据'));
  await screen.findByRole('alert');
  const line = document.querySelector('[data-oria-core-import-diagnostic]');
  expect(line?.textContent).toBe('copy · UNSAFE_PATH · memories');
  expect(line?.textContent).not.toMatch(/[㐀-鿿]/);
  // The diagnostic resets when a later attempt succeeds.
  api.initialize.mockResolvedValueOnce({ ok: true } as never);
  fireEvent.click(screen.getByText('导入已有 Oria Core 数据'));
  await screen.findByText('workspace');
  expect(document.querySelector('[data-oria-core-import-diagnostic]')).toBeNull();
});

it('formats helper exit metadata without messages', async () => {
  const api = bridge();
  api.initialize.mockResolvedValueOnce({
    ok: false,
    code: 'IMPORT_FAILED',
    error: '导入未完成。请检查源目录、兼容性和可用空间后重试。',
    diagnostic: {
      stage: 'history',
      reason: 'IMPORT_FAILED',
      helperExit: { code: 1, signal: null },
    },
  } as never);
  render(
    <OriaCoreInitializationGate language="zh">
      <div>workspace</div>
    </OriaCoreInitializationGate>
  );
  fireEvent.click(await screen.findByText('导入已有 Oria Core 数据'));
  await screen.findByRole('alert');
  expect(document.querySelector('[data-oria-core-import-diagnostic]')?.textContent).toBe(
    'history · IMPORT_FAILED · exit=1'
  );
});

it('can import config without an unsupported history DB and persist later choice', async () => {
  const api = bridge();
  const view = render(
    <OriaCoreInitializationGate language="zh">
      <div>workspace</div>
    </OriaCoreInitializationGate>
  );
  fireEvent.click(await screen.findByLabelText('历史会话'));
  fireEvent.click(screen.getByText('导入已有 Oria Core 数据'));
  await waitFor(() =>
    expect(api.initialize).toHaveBeenCalledWith(
      expect.objectContaining({ config: true, history: false })
    )
  );
  view.unmount();
  render(
    <OriaCoreInitializationGate language="zh">
      <div>workspace</div>
    </OriaCoreInitializationGate>
  );
  fireEvent.click(await screen.findByText('稍后'));
  await waitFor(() =>
    expect(api.initialize).toHaveBeenLastCalledWith({ mode: 'fresh', deferred: true })
  );
});
it('renders English initialization, import report and coded errors', async () => {
  const api = bridge();
  api.initialize
    .mockResolvedValueOnce({ ok: false, code: 'BUSY', error: '导入正在进行中。' } as never)
    .mockResolvedValueOnce({
      ok: true,
      report: {
        copiedFiles: 3,
        archivedFiles: 2,
        keptConflicts: 1,
        history: {
          importedSessions: 4,
          skippedSessions: 1,
          conflictSessions: 2,
          completeness: 'partial',
        },
      },
    } as never);
  render(
    <OriaCoreInitializationGate language="en">
      <div>workspace</div>
    </OriaCoreInitializationGate>
  );
  fireEvent.click(await screen.findByText('Import existing Oria Core data'));
  await screen.findByText('Import is in progress.');
  fireEvent.click(screen.getByText('Import existing Oria Core data'));
  await screen.findByText(/Import complete. Copied 3 files/);
  expect(document.body.textContent).toContain('4 sessions added, 1 skipped, 2 conflicts');
  expect(document.body.textContent).not.toMatch(/[\u3400-\u9fff]/);
});

it('shows copy progress and a cancel button while the import runs', async () => {
  const api = bridge();
  let confirmCancellation!: () => void;
  const cancellation = new Promise<void>((resolve) => {
    confirmCancellation = resolve;
  });
  api.initialize.mockImplementationOnce(async () => {
    await cancellation;
    return { ok: false, code: 'CANCELLED', diagnostic: { stage: 'copy', reason: 'CANCELLED' } };
  });
  api.cancel.mockImplementationOnce(async () => {
    confirmCancellation();
    return { ok: true, cancelled: true };
  });
  render(
    <OriaCoreInitializationGate language="zh">
      <div>workspace</div>
    </OriaCoreInitializationGate>
  );
  fireEvent.click(await screen.findByText('\u5bfc\u5165\u5df2\u6709 Oria Core \u6570\u636e'));
  await screen.findByText(
    '\u6b63\u5728\u51c6\u5907\u72ec\u7acb\u5b9e\u4f8b\uff0c\u8bf7\u52ff\u5173\u95ed\u5e94\u7528\u2026'
  );
  // The progress line only appears once events arrive; cancel is available while busy.
  expect(document.body.textContent).not.toContain('\u6b63\u5728\u590d\u5236');
  act(() => {
    api.emitProgress({ processedFiles: 3, totalFiles: 10, processedBytes: 1024, totalBytes: 4096 });
  });
  await screen.findByText(
    '\u6b63\u5728\u590d\u5236 3 / 10 \u4e2a\u6587\u4ef6\uff081.0 KB / 4.0 KB\uff09\u2026'
  );
  const cancel = document.querySelector('[data-oria-core-import-cancel]') as HTMLButtonElement;
  expect(cancel?.textContent).toBe('\u53d6\u6d88\u5bfc\u5165');
  fireEvent.click(cancel);
  await waitFor(() => expect(api.cancel).toHaveBeenCalledOnce());
  await screen.findByText(zh['settings.oriaCoreInit.cancelSuccess']);
  expect(getOriaCoreImportResult()?.status).toBe('cancelled');
});

it('reports a user cancel as success copy without an error alert', async () => {
  const api = bridge();
  api.initialize.mockResolvedValueOnce({
    ok: false,
    code: 'CANCELLED',
    diagnostic: { stage: 'copy', reason: 'CANCELLED' },
  } as never);
  render(
    <OriaCoreInitializationGate language="zh">
      <div>workspace</div>
    </OriaCoreInitializationGate>
  );
  fireEvent.click(await screen.findByText('\u5bfc\u5165\u5df2\u6709 Oria Core \u6570\u636e'));
  await screen.findByText(
    '\u5bfc\u5165\u5df2\u53d6\u6d88\uff0c\u672a\u505a\u4efb\u4f55\u66f4\u6539\u3002'
  );
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByText('workspace')).toBeNull();
});

it('renders insufficient-space copy with needed and available sizes', async () => {
  const api = bridge();
  api.initialize.mockResolvedValueOnce({
    ok: false,
    code: 'INSUFFICIENT_SPACE',
    diagnostic: {
      stage: 'space',
      reason: 'INSUFFICIENT_SPACE',
      space: {
        neededBytes: 2 * 1024 ** 3,
        availableBytes: 512 * 1024 ** 2,
        headroomBytes: 512 * 1024 ** 2,
      },
    },
  } as never);
  render(
    <OriaCoreInitializationGate language="zh">
      <div>workspace</div>
    </OriaCoreInitializationGate>
  );
  fireEvent.click(await screen.findByText('\u5bfc\u5165\u5df2\u6709 Oria Core \u6570\u636e'));
  await screen.findByText(
    '\u53ef\u7528\u7a7a\u95f4\u4e0d\u8db3\uff1a\u9700\u8981 2.0 GB\uff0c\u53ef\u7528 512.0 MB\u3002'
  );
});

it('lists advisory large-file warnings in the import report', async () => {
  const api = bridge();
  api.initialize.mockResolvedValueOnce({
    ok: true,
    report: {
      copiedFiles: 2,
      archivedFiles: 0,
      keptConflicts: 0,
      largeFiles: [{ entry: 'memories/huge.bin', bytes: 2 * 1024 ** 3 }],
    },
  } as never);
  render(
    <OriaCoreInitializationGate language="zh">
      <div>workspace</div>
    </OriaCoreInitializationGate>
  );
  fireEvent.click(await screen.findByText('\u5bfc\u5165\u5df2\u6709 Oria Core \u6570\u636e'));
  const warning = await screen.findByText(
    '\u5df2\u590d\u5236\u5927\u6587\u4ef6\uff1amemories/huge.bin\uff082.0 GB\uff09'
  );
  expect(warning.hasAttribute('data-oria-core-import-large-file')).toBe(true);
});

it('reports the unlisted large-file total when the advisory list is truncated', async () => {
  const api = bridge();
  api.initialize.mockResolvedValueOnce({
    ok: true,
    report: {
      copiedFiles: 2,
      archivedFiles: 0,
      keptConflicts: 0,
      largeFiles: [{ entry: 'memories/huge.bin', bytes: 2 * 1024 ** 3 }],
      largeFilesTotal: 3,
    },
  } as never);
  render(
    <OriaCoreInitializationGate language="zh">
      <div>workspace</div>
    </OriaCoreInitializationGate>
  );
  fireEvent.click(await screen.findByText('\u5bfc\u5165\u5df2\u6709 Oria Core \u6570\u636e'));
  const more = await screen.findByText(
    '\u53e6\u6709 2 \u4e2a\u5927\u6587\u4ef6\u5df2\u590d\u5236\u4f46\u672a\u5217\u51fa\u3002'
  );
  expect(more.hasAttribute('data-oria-core-import-large-file-total')).toBe(true);
});

it('shows the skipped-entries notice in English without CJK characters', async () => {
  const api = bridge();
  api.initialize.mockResolvedValueOnce({
    ok: true,
    report: {
      copiedFiles: 2,
      archivedFiles: 0,
      omittedCategories: ['oauth'],
      skipped: [
        { path: 'memories/cloud', reason: 'SYMLINK_OUTSIDE_ROOT' },
        { path: 'memories/stall', reason: 'SPECIAL_FILE' },
      ],
      // Capped list (2 shown) with a larger true total.
      skippedTotal: 3,
    },
  } as never);
  render(
    <OriaCoreInitializationGate language="en">
      <div>workspace</div>
    </OriaCoreInitializationGate>
  );
  fireEvent.click(await screen.findByText('Import existing Oria Core data'));
  await screen.findByText(/Skipped 3 entries/);
  const notice = document.querySelector('[data-oria-core-import-skipped]');
  expect(notice?.textContent).toContain('memories/cloud');
  expect(notice?.textContent).toContain('symbolic link pointing outside the Oria Core folder');
  expect(notice?.textContent).toContain('memories/stall');
  expect(notice?.textContent).toContain('special file (pipe, socket or device)');
  expect(notice?.textContent).toContain(
    'copy the content into the Oria Core folder and import again'
  );
  expect(document.body.textContent).not.toMatch(/[\u3040-\u30ff\u3400-\u9fff]/);
});

it('renders the skipped-entries notice in Chinese on the Settings re-import report', async () => {
  const api = bridge(true);
  api.initialize.mockResolvedValueOnce({
    ok: true,
    report: {
      copiedFiles: 1,
      archivedFiles: 0,
      omittedCategories: [],
      skipped: [{ path: 'memories/gone', reason: 'SYMLINK_BROKEN' }],
      skippedTotal: 1,
    },
  } as never);
  render(<OriaCoreImportSettings language="zh" />);
  fireEvent.click(await screen.findByText('\u5bfc\u5165\u5df2\u6709 Oria Core \u6570\u636e'));
  await screen.findByText(
    /\u5df2\u8df3\u8fc7 1 \u4e2a\u65e0\u6cd5\u5b89\u5168\u5bfc\u5165\u7684\u6761\u76ee/
  );
  const notice = document.querySelector('[data-oria-core-import-skipped]');
  expect(notice?.textContent).toContain('memories/gone');
  expect(notice?.textContent).toContain('\u5931\u6548\u7684\u8f6f\u94fe\u63a5');
  expect(notice?.textContent).toContain(
    '\u590d\u5236\u5230 Oria Core \u76ee\u5f55\u540e\u91cd\u65b0\u5bfc\u5165'
  );
});

it('hides the skipped notice when nothing was skipped', async () => {
  const api = bridge();
  api.initialize.mockResolvedValueOnce({
    ok: true,
    report: { copiedFiles: 1, archivedFiles: 0, omittedCategories: [], skippedTotal: 0 },
  } as never);
  render(
    <OriaCoreInitializationGate language="en">
      <div>workspace</div>
    </OriaCoreInitializationGate>
  );
  fireEvent.click(await screen.findByText('Import existing Oria Core data'));
  await screen.findByText(/Import complete/);
  expect(document.querySelector('[data-oria-core-import-skipped]')).toBeNull();
});

it('keeps the last success report across a Maintenance sub-page switch', async () => {
  const api = bridge(true);
  api.initialize.mockResolvedValueOnce({
    ok: true,
    report: {
      copiedFiles: 2,
      archivedFiles: 1,
      keptConflicts: 1,
      omittedCategories: [],
      history: {
        importedSessions: 3,
        skippedSessions: 1,
        conflictSessions: 0,
        completeness: 'partial',
      },
      largeFiles: [{ entry: 'memories/huge.bin', bytes: 2 * 1024 ** 3 }],
      skipped: [{ path: 'memories/cloud', reason: 'SYMLINK_OUTSIDE_ROOT' }],
      skippedTotal: 1,
    },
  } as never);
  const first = render(<OriaCoreImportSettings language="zh" />);
  fireEvent.click(await screen.findByText('导入已有 Oria Core 数据'));
  await screen.findByText(/导入已完成。复制 2 个文件/);
  // Switching away from the Maintenance & Ops sub-page unmounts ImportChoice.
  first.unmount();
  render(<OriaCoreImportSettings language="zh" />);
  await screen.findByText(/导入已完成。复制 2 个文件/);
  expect(document.querySelector('[data-oria-core-import-large-file]')?.textContent).toContain(
    'memories/huge.bin'
  );
  const skipped = document.querySelector('[data-oria-core-import-skipped]');
  expect(skipped?.textContent).toContain('memories/cloud');
  expect(skipped?.textContent).toContain('指向 Oria Core 目录之外的软链接');
  expect(getOriaCoreImportResult()?.status).toBe('success');
});

it('keeps the failure diagnostic across an ImportChoice remount', async () => {
  const api = bridge(true);
  api.initialize.mockResolvedValueOnce({
    ok: false,
    code: 'IMPORT_FAILED',
    error: '导入未完成。请检查源目录、兼容性和可用空间后重试。',
    diagnostic: { stage: 'copy', reason: 'UNSAFE_PATH', entry: 'memories' },
  } as never);
  const first = render(<OriaCoreImportSettings language="zh" />);
  fireEvent.click(await screen.findByText('导入已有 Oria Core 数据'));
  await screen.findByRole('alert');
  first.unmount();
  // Simulates the repair-page early return unmounting the settings overlay.
  render(<OriaCoreImportSettings language="zh" />);
  await screen.findByRole('alert');
  expect(document.querySelector('[data-oria-core-import-diagnostic]')?.textContent).toBe(
    'copy · UNSAFE_PATH · memories'
  );
  expect(getOriaCoreImportResult()?.status).toBe('failure');
});

it('replaces the previous result as soon as a new import starts', async () => {
  const api = bridge(true);
  api.initialize.mockResolvedValueOnce({
    ok: false,
    code: 'BUSY',
    error: '导入正在进行中。',
  } as never);
  render(<OriaCoreImportSettings language="zh" />);
  fireEvent.click(await screen.findByText('导入已有 Oria Core 数据'));
  await screen.findByRole('alert');
  api.initialize.mockImplementationOnce(() => new Promise(() => undefined));
  fireEvent.click(screen.getByText('导入已有 Oria Core 数据'));
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  expect(getOriaCoreImportResult()?.status).toBe('running');
  await screen.findByText('正在准备独立实例，请勿关闭应用…');
});

it('clears the last report only when Done dismisses it', async () => {
  const api = bridge(true);
  api.initialize.mockResolvedValueOnce({
    ok: true,
    report: { copiedFiles: 1, archivedFiles: 0, omittedCategories: [] },
  } as never);
  render(<OriaCoreImportSettings language="zh" />);
  fireEvent.click(await screen.findByText('导入已有 Oria Core 数据'));
  await screen.findByText(/导入已完成。复制 1 个文件/);
  expect(getOriaCoreImportResult()?.status).toBe('success');
  fireEvent.click(screen.getByText('完成'));
  await waitFor(() => expect(getOriaCoreImportResult()).toBeNull());
  await screen.findByText('导入已有 Oria Core 数据');
});

it('keeps the new import-result strings free of CJK in English with Chinese in zh', () => {
  for (const key of [
    'settings.oriaCoreImport.resultTitle',
    'settings.oriaCoreImport.finished',
  ] as const) {
    expect(en[key]?.trim(), key).toBeTruthy();
    expect(zh[key]?.trim(), key).toBeTruthy();
    expect(en[key], key).not.toMatch(/[\u3040-\u30ff\u3400-\u9fff]/);
    expect(zh[key], key).toMatch(/[\u3400-\u9fff]/);
    expect(en[key].match(/\{\w+\}/g) ?? [], key).toEqual(zh[key].match(/\{\w+\}/g) ?? []);
  }
});

it('keeps mid-flight progress after ImportChoice unmounts and records the eventual report', async () => {
  const api = bridge(true);
  let settle!: (value: unknown) => void;
  api.initialize.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        settle = resolve;
      })
  );
  const first = render(<OriaCoreImportSettings language="zh" />);
  fireEvent.click(await screen.findByText('导入已有 Oria Core 数据'));
  await waitFor(() => expect(getOriaCoreImportResult()?.status).toBe('running'));
  first.unmount();
  // No import or repair surface is mounted. Progress must still reach the store
  // (closing Settings / leaving Maintenance used to drop the listener).
  api.emitProgress({
    processedFiles: 3,
    totalFiles: 10,
    processedBytes: 30,
    totalBytes: 100,
  });
  expect(getOriaCoreImportResult()).toEqual({
    status: 'running',
    progress: { processedFiles: 3, totalFiles: 10, processedBytes: 30, totalBytes: 100 },
  });
  const mid = render(<OriaCoreImportSettings language="zh" />);
  await screen.findByText('正在复制 3 / 10 个文件（30 B / 100 B）…');
  mid.unmount();
  settle({
    ok: true,
    report: { copiedFiles: 10, archivedFiles: 0, omittedCategories: [] },
  });
  await waitFor(() => expect(getOriaCoreImportResult()?.status).toBe('success'));
  render(<OriaCoreImportSettings language="zh" />);
  await screen.findByText(/导入已完成。复制 10 个文件/);
});

it('lets the user dismiss a retained failure or cancel without starting a new import', async () => {
  const api = bridge(true);
  api.initialize.mockResolvedValueOnce({
    ok: false,
    code: 'IMPORT_FAILED',
    diagnostic: { stage: 'copy', reason: 'UNSAFE_PATH', entry: 'memories' },
  } as never);
  render(<OriaCoreImportSettings language="zh" />);
  fireEvent.click(await screen.findByText('导入已有 Oria Core 数据'));
  await screen.findByRole('alert');
  expect(getOriaCoreImportResult()?.status).toBe('failure');
  fireEvent.click(document.querySelector('[data-oria-core-import-dismiss]')!);
  await waitFor(() => expect(getOriaCoreImportResult()).toBeNull());
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText('导入已有 Oria Core 数据')).toBeTruthy();

  api.initialize.mockResolvedValueOnce({
    ok: false,
    diagnostic: { reason: 'CANCELLED' },
  } as never);
  fireEvent.click(screen.getByText('导入已有 Oria Core 数据'));
  await screen.findByText(zh['settings.oriaCoreInit.cancelSuccess']);
  expect(getOriaCoreImportResult()?.status).toBe('cancelled');
  fireEvent.click(document.querySelector('[data-oria-core-import-dismiss]')!);
  await waitFor(() => expect(getOriaCoreImportResult()).toBeNull());
});

// History-cap failures (Line P): the per-session Hermes-upstream cap must get
// its own explanation in both product languages, never a raw i18n key and
// never the helper's raw message.
it('shows friendly Chinese copy for a history session-cap failure', async () => {
  const api = bridge();
  api.initialize.mockResolvedValueOnce({
    ok: false,
    code: 'IMPORT_FAILED',
    // A raw helper message as if it had leaked across IPC: it must not render.
    error: 'A session exceeds the safe logical import limit; export it separately.',
    diagnostic: { stage: 'history', reason: 'SESSION_LIMIT' },
  } as never);
  render(
    <OriaCoreInitializationGate language="zh">
      <div>workspace</div>
    </OriaCoreInitializationGate>
  );
  fireEvent.click(await screen.findByText('导入已有 Oria Core 数据'));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toBe(zh['settings.oriaCoreInit.error.SESSION_LIMIT']);
  expect(zh['settings.oriaCoreInit.error.SESSION_LIMIT']).toContain('Oria Core 上游');
  expect(zh['settings.oriaCoreInit.error.SESSION_LIMIT']).toContain('10,000');
  // SESSION_LIMIT copy nits: no aggregate "full import" cap claim (the 500
  // sessions / 25 MB / 50,000 messages gates apply per import_sessions() call,
  // not to a whole import) and no skip/omit wording — the import is rejected
  // whole and the instance is left unchanged.
  expect(zh['settings.oriaCoreInit.error.SESSION_LIMIT']).not.toContain('500');
  expect(zh['settings.oriaCoreInit.error.SESSION_LIMIT']).not.toContain('25 MB');
  expect(zh['settings.oriaCoreInit.error.SESSION_LIMIT']).not.toContain('50,000');
  expect(zh['settings.oriaCoreInit.error.SESSION_LIMIT']).not.toMatch(/跳过|忽略|省略/);
  expect(document.body.textContent).not.toContain('settings.oriaCoreInit.error');
  expect(document.body.textContent).not.toContain('safe logical import limit');
  expect(document.querySelector('[data-oria-core-import-diagnostic]')?.textContent).toBe(
    'history · SESSION_LIMIT'
  );
});

it('shows friendly English copy for a history session-cap failure', async () => {
  const api = bridge();
  api.initialize.mockResolvedValueOnce({
    ok: false,
    code: 'IMPORT_FAILED',
    error: 'A session exceeds the safe logical import limit; export it separately.',
    diagnostic: { stage: 'history', reason: 'SESSION_LIMIT' },
  } as never);
  render(
    <OriaCoreInitializationGate language="en">
      <div>workspace</div>
    </OriaCoreInitializationGate>
  );
  fireEvent.click(await screen.findByText('Import existing Oria Core data'));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toBe(en['settings.oriaCoreInit.error.SESSION_LIMIT']);
  expect(en['settings.oriaCoreInit.error.SESSION_LIMIT']).toContain('Oria Core upstream');
  expect(en['settings.oriaCoreInit.error.SESSION_LIMIT']).toContain('10,000');
  // SESSION_LIMIT copy nits: no aggregate "full import" cap claim and no
  // skip/omit wording (see the zh counterpart above).
  expect(en['settings.oriaCoreInit.error.SESSION_LIMIT']).not.toContain('500');
  expect(en['settings.oriaCoreInit.error.SESSION_LIMIT']).not.toContain('25 MB');
  expect(en['settings.oriaCoreInit.error.SESSION_LIMIT']).not.toContain('50,000');
  expect(en['settings.oriaCoreInit.error.SESSION_LIMIT']).not.toMatch(/skip|omit|ignored/i);
  expect(document.body.textContent).not.toContain('settings.oriaCoreInit.error');
  expect(document.body.textContent).not.toContain('safe logical import limit');
  expect(document.body.textContent).not.toMatch(/[㐀-鿿]/);
});

it('shows generic size-limit copy for snapshot/instance caps, never the session-cap message', async () => {
  const api = bridge();
  // The 10 GiB history snapshot preflight shares stage 'history' with the
  // session cap; only the reason tells them apart.
  api.initialize.mockResolvedValueOnce({
    ok: false,
    code: 'IMPORT_FAILED',
    diagnostic: { stage: 'history', reason: 'SIZE_LIMIT' },
  } as never);
  render(
    <OriaCoreInitializationGate language="zh">
      <div>workspace</div>
    </OriaCoreInitializationGate>
  );
  fireEvent.click(await screen.findByText('导入已有 Oria Core 数据'));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toBe(zh['settings.oriaCoreInit.error.SIZE_LIMIT']);
  expect(document.body.textContent).not.toContain(zh['settings.oriaCoreInit.error.SESSION_LIMIT']);
  expect(document.body.textContent).not.toContain('settings.oriaCoreInit.error');
  expect(document.querySelector('[data-oria-core-import-diagnostic]')?.textContent).toBe(
    'history · SIZE_LIMIT'
  );
});

it('maps failed outcomes to friendly keys by sanitized reason', () => {
  expect(
    importFailureErrorKey('IMPORT_FAILED', { stage: 'history', reason: 'SESSION_LIMIT' })
  ).toBe('settings.oriaCoreInit.error.SESSION_LIMIT');
  expect(importFailureErrorKey('IMPORT_FAILED', { stage: 'history', reason: 'SIZE_LIMIT' })).toBe(
    'settings.oriaCoreInit.error.SIZE_LIMIT'
  );
  expect(importFailureErrorKey('IMPORT_FAILED', { stage: 'copy', reason: 'SIZE_LIMIT' })).toBe(
    'settings.oriaCoreInit.error.SIZE_LIMIT'
  );
  expect(importFailureErrorKey('SIZE_LIMIT')).toBe('settings.oriaCoreInit.error.SIZE_LIMIT');
  expect(importFailureErrorKey('IMPORT_FAILED', { stage: 'copy', reason: 'UNSAFE_PATH' })).toBe(
    'settings.oriaCoreInit.error.IMPORT_FAILED'
  );
  expect(importFailureErrorKey(undefined)).toBe('settings.oriaCoreInit.importFailed');
});

describe('launch authority status', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  const mount = () =>
    render(
      <OriaCoreInitializationGate language="en" renderFirstRun={() => <div>fresh</div>}>
        <div>workspace</div>
      </OriaCoreInitializationGate>
    );
  const busy = { initialized: false, busy: true, sourceAvailable: false };
  it('waits through a transient bridge failure and a short maintenance lock without showing setup', async () => {
    const api = bridge(true);
    api.status
      .mockImplementationOnce(() => {
        throw new Error('ERR_IPC_CHANNEL_CLOSED');
      })
      .mockResolvedValueOnce(busy);
    mount();
    await advance(0);
    expect(screen.queryByRole('alert')).toBeNull();
    await advance(500);
    expect(screen.queryByRole('button')).toBeNull();
    await advance(1600);
    expect(screen.getByText('workspace')).toBeTruthy();
    expect(api.status).toHaveBeenCalledTimes(3);
    expect(api.status).toHaveBeenLastCalledWith('launch');
    expect(api.initialize).not.toHaveBeenCalled();
  });
  it('expires a hung read, ignores its late first-run reply and stops polling after success', async () => {
    const api = bridge(true);
    let release!: () => void;
    api.status.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({ ...busy, busy: false });
        })
    );
    mount();
    await advance(12500);
    expect(screen.getByText('workspace')).toBeTruthy();
    await act(async () => release());
    await advance(30000);
    expect(screen.getByText('workspace')).toBeTruthy();
    expect(api.status).toHaveBeenCalledTimes(2);
  });
  it('bounds a silent bridge and allows a user-initiated fresh read', async () => {
    const api = bridge(true);
    api.status.mockImplementation(() => new Promise(() => {}));
    mount();
    await advance(35000);
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(api.status).toHaveBeenCalledTimes(3);
    api.status.mockResolvedValue({ ...busy, initialized: true, busy: false });
    fireEvent.click(screen.getByRole('button', { name: /Retry/i }));
    await advance(0);
    expect(screen.getByText('workspace')).toBeTruthy();
    expect(api.initialize).not.toHaveBeenCalled();
  });
  it.each([{}, { initialized: true, busy: false, error: 'UNSAFE_PATH' }])(
    'keeps invalid or unsafe authority replies gated (%j)',
    async (value) => {
      const api = bridge(true);
      api.status.mockResolvedValue(value as Awaited<ReturnType<typeof api.status>>);
      mount();
      await advance(1000);
      expect(screen.getByRole('alert')).toBeTruthy();
      expect(screen.queryByText('fresh')).toBeNull();
      expect(screen.queryByText('workspace')).toBeNull();
      expect(api.status).toHaveBeenCalledTimes(1);
      expect(api.initialize).not.toHaveBeenCalled();
    }
  );
  it('lets a manual check supersede a late maintenance check without reverting to setup', async () => {
    const api = bridge(true);
    const late = Promise.withResolvers<typeof busy>();
    api.status
      .mockResolvedValueOnce(busy)
      .mockResolvedValueOnce(busy)
      .mockResolvedValueOnce(busy)
      .mockReturnValueOnce(late.promise);
    mount();
    await advance(3000);
    expect(api.status).toHaveBeenCalledTimes(4);
    fireEvent.click(screen.getByRole('button', { name: /Retry/i }));
    await advance(0);
    expect(screen.getByText('workspace')).toBeTruthy();
    await act(async () => late.resolve({ ...busy, busy: false }));
    await advance(30000);
    expect(screen.getByText('workspace')).toBeTruthy();
    expect(api.status).toHaveBeenCalledTimes(5);
    expect(api.initialize).not.toHaveBeenCalled();
  });
  it('uses the verified instance when renderer preferences are unreadable', async () => {
    const api = bridge(true);
    const storage = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('Denied by policy', 'SecurityError');
    });
    try {
      mount();
      await advance(0);
      expect(screen.getByText('workspace')).toBeTruthy();
      expect(api.initialize).not.toHaveBeenCalled();
    } finally {
      storage.mockRestore();
    }
  });
  it('cancels lock rechecks on unmount', async () => {
    const api = bridge();
    api.status.mockResolvedValue(busy);
    const view = mount();
    await advance(0);
    view.unmount();
    await advance(30000);
    expect(api.status).toHaveBeenCalledTimes(1);
  });
});
