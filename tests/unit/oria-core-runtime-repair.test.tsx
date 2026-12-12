import { act, create, type HostNode, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OriaEngineRepair } from '../../src/modules/oria-shell/components/OriaEngineRepair';
import {
  getOriaCoreImportResult,
  resetOriaCoreImportResultForTests,
  setOriaCoreImportResult,
} from '../../src/modules/oria-shell/model/oriaCoreImportResultStore';
import type { OriaCoreRuntimeStatusView } from '../../src/modules/oria-shell/model/types';
import { en } from '../../src/shared/i18n/locales/en';
import { zh } from '../../src/shared/i18n/locales/zh';

type HubApi = Pick<ElectronAPI['oriaCore'], 'startHubOp' | 'getHubOpStatus' | 'getCrashForensics'>;

const crashedStatus: OriaCoreRuntimeStatusView = {
  state: 'crashed',
  version: 'fixture-version',
  commit: 'fixture-commit',
  failure: { code: 'ORIA_CORE_EXITED', message: 'gateway exited with code 1' },
};

const forensicsFixture: NonNullable<OriaCoreRuntimeStatusView['lastCrash']> = {
  id: '20260818-120000-deadbeef',
  at: '2026-08-18T12:00:00.000Z',
  state: 'crashed',
  failure: { code: 'ORIA_CORE_PROCESS_EXIT', message: 'boom', exitCode: 9, signal: 'SIGSEGV' },
  pid: 1234,
  uptimeMs: 45_000,
  stderrTail: ['Traceback (most recent call last):', 'RuntimeError: boom'],
  lastRpc: { method: 'session.list', at: '2026-08-18T11:59:59.000Z' },
  restartAttempt: 3,
  recentRestarts: [1, 2, 3],
};

function textOf(node: HostNode): string {
  let text = '';
  const visit = (instance: HostNode) => {
    for (const child of instance.children) {
      if (typeof child === 'string') text += child;
      else visit(child);
    }
  };
  visit(node);
  return text;
}

async function waitFor(check: () => boolean, attempts = 20): Promise<void> {
  for (let index = 0; index < attempts; index += 1) {
    if (check()) return;
    await act(async () => undefined);
  }
  if (!check()) throw new Error('condition never settled');
}

// Module-level so it also covers the standalone cases below the describe.
beforeEach(() => resetOriaCoreImportResultForTests());

describe('OriaEngineRepair', () => {
  let hubApi: Partial<HubApi>;

  beforeEach(() => {
    hubApi = {
      startHubOp: vi.fn(async () => ({
        action: 'doctor' as const,
        running: false,
        pid: null,
        startedAt: '2026-08-18T00:00:00.000Z',
        exitCode: 0,
        error: null,
        archive: null,
        lines: ['=== doctor started ===', 'all checks passed'],
      })),
      getHubOpStatus: vi.fn(async () => ({
        action: 'doctor' as const,
        running: false,
        pid: null,
        startedAt: '2026-08-18T00:00:00.000Z',
        exitCode: 0,
        error: null,
        archive: null,
        lines: ['=== doctor started ===', 'all checks passed'],
      })),
      getCrashForensics: vi.fn(async () => []),
    };
    vi.stubGlobal('window', {
      electronAPI: { oriaCore: hubApi },
      setInterval: (...args: Parameters<typeof setInterval>) => globalThis.setInterval(...args),
      clearInterval: (...args: Parameters<typeof clearInterval>) =>
        globalThis.clearInterval(...args),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function render(status: OriaCoreRuntimeStatusView = crashedStatus, language = 'zh') {
    let renderer: RenderedTree | undefined;
    act(() => {
      renderer = create(<OriaEngineRepair language={language} status={status} error={null} />);
    });
    return {
      renderer: renderer!,
      rerender(next: OriaCoreRuntimeStatusView) {
        act(() => {
          renderer!.update(<OriaEngineRepair language={language} status={next} error={null} />);
        });
      },
      unmount() {
        act(() => renderer?.unmount());
      },
    };
  }

  it('offers independent backup recovery and blocks doctor for newer data', async () => {
    const initialize = vi.fn(async () => ({ ok: true }));
    const status = vi.fn(async () => ({
      initialized: true,
      busy: false,
      sourceAvailable: false,
      backups: [{ id: 'backup-id', createdAt: 1, schema: 32, pinned: false }],
      recoveredName: 'hermes-recovered-test',
    }));
    Object.assign(window.electronAPI, { oriaCoreInitialization: { status, initialize } });
    const h = render({
      ...crashedStatus,
      state: 'invalid',
      failure: { code: 'DOWNGRADE_BLOCKED', message: '数据比内置 Hermes 新' },
    });
    try {
      await waitFor(() => textOf(h.renderer.root).includes('schema 32'));
      expect(textOf(h.renderer.root)).toContain('保留最新实例');
      expect(
        h.renderer.root.findByProps({ 'data-oria-core-repair-doctor': true }).props.disabled
      ).toBe(true);
      const button = h.renderer.root
        .findAllByType('button')
        .find((node) => textOf(node).includes('schema 32'))!;
      await act(async () => {
        await button.props.onClick();
      });
      expect(initialize).toHaveBeenCalledWith({ mode: 'restore', backupId: 'backup-id' });
      expect(textOf(h.renderer.root)).toContain('hermes-recovered-test');
      expect(hubApi.startHubOp).not.toHaveBeenCalled();
    } finally {
      h.unmount();
    }
  });

  it('clears the compatibility prompt and backup list after a successful restore (R8B-GUI-01)', async () => {
    const initialize = vi.fn(async () => ({ ok: true }));
    const status = vi.fn(async () => ({
      initialized: true,
      busy: false,
      sourceAvailable: false,
      backups: [{ id: 'backup-id', createdAt: 1, schema: 32, pinned: false }],
      recoveredName: 'hermes-recovered-test',
    }));
    Object.assign(window.electronAPI, { oriaCoreInitialization: { status, initialize } });
    const h = render({
      ...crashedStatus,
      state: 'invalid',
      failure: { code: 'DOWNGRADE_BLOCKED', message: '数据比内置 Hermes 新' },
    });
    try {
      await waitFor(() => textOf(h.renderer.root).includes('schema 32'));
      // The initiating prompt and the backup list are visible before the restore.
      expect(textOf(h.renderer.root)).toContain('保留最新实例');
      const button = h.renderer.root
        .findAllByType('button')
        .find((node) => textOf(node).includes('schema 32'))!;
      await act(async () => {
        await button.props.onClick();
      });
      await waitFor(() => textOf(h.renderer.root).includes('已创建独立恢复实例'));
      const text = textOf(h.renderer.root);
      // Success state: the old prompt and the backup list are gone…
      expect(text).not.toContain('保留最新实例');
      expect(text).not.toContain('schema 32');
      expect(text).not.toContain('没有可用的升级备份');
      // …and the success message (with the recovered instance name) stays.
      expect(text).toContain('已创建独立恢复实例：hermes-recovered-test');
      expect(initialize).toHaveBeenCalledWith({ mode: 'restore', backupId: 'backup-id' });
    } finally {
      h.unmount();
    }
  });

  it('keeps the error and the backup list usable after a failed restore (R8B-GUI-01)', async () => {
    const initialize = vi.fn(async () => ({ ok: false }));
    const status = vi.fn(async () => ({
      initialized: true,
      busy: false,
      sourceAvailable: false,
      backups: [{ id: 'backup-id', createdAt: 1, schema: 32, pinned: false }],
    }));
    Object.assign(window.electronAPI, { oriaCoreInitialization: { status, initialize } });
    const h = render({
      ...crashedStatus,
      state: 'invalid',
      failure: { code: 'DOWNGRADE_BLOCKED', message: '数据比内置 Hermes 新' },
    });
    try {
      await waitFor(() => textOf(h.renderer.root).includes('schema 32'));
      const button = h.renderer.root
        .findAllByType('button')
        .find((node) => textOf(node).includes('schema 32'))!;
      await act(async () => {
        await button.props.onClick();
      });
      await waitFor(() => textOf(h.renderer.root).includes('恢复失败。'));
      const text = textOf(h.renderer.root);
      // Failure state: the error shows and the initiating prompt + list stay.
      expect(text).toContain('保留最新实例');
      expect(text).toContain('schema 32');
      const retry = h.renderer.root
        .findAllByType('button')
        .find((node) => textOf(node).includes('schema 32'));
      expect(retry).toBeDefined();
    } finally {
      h.unmount();
    }
  });

  it('renders the gate with runtime evidence', () => {
    const h = render();
    const text = textOf(h.renderer.root);
    expect(text).toContain('Oria Core 内核暂时不可用');
    expect(text).toContain('状态: 已崩溃');
    expect(text).toContain('ORIA_CORE_EXITED');
    expect(h.renderer.root.findAllByProps({ 'data-oria-core-runtime-repair': true })).toHaveLength(
      1
    );
    expect(h.renderer.root.findAllByProps({ 'data-oria-core-repair-evidence': true })).toHaveLength(
      1
    );
    h.unmount();
  });

  it.each([
    ['starting', '启动中', 'Starting'],
    ['restarting', '重启中', 'Restarting'],
    ['stopping', '停止中', 'Stopping'],
    ['stopped', '已停止', 'Stopped'],
    ['ready', '已就绪', 'Ready'],
    ['running', '运行中', 'Running'],
    ['failed', '失败', 'Failed'],
    ['invalid', '不可用', 'Invalid'],
    ['future-state', '未知状态', 'Unknown state'],
  ])('shows a localized diagnostic status for %s', (state, chinese, english) => {
    // Include states from newer or older runtime versions across the IPC boundary.
    const status = { ...crashedStatus, state: state as OriaCoreRuntimeStatusView['state'] };
    const zhRepair = render(status, 'zh');
    const enRepair = render(status, 'en');
    try {
      expect(textOf(zhRepair.renderer.root.findByType('dl'))).toContain(`状态: ${chinese}`);
      expect(textOf(enRepair.renderer.root.findByType('dl'))).toContain(`State: ${english}`);
    } finally {
      zhRepair.unmount();
      enRepair.unmount();
    }
  });

  it('runs doctor and shows the output tail', async () => {
    const h = render();
    const button = h.renderer.root.findByProps({ 'data-oria-core-repair-doctor': true });
    await act(async () => {
      button.props.onClick();
    });
    await waitFor(
      () =>
        h.renderer.root.findAllByProps({ 'data-oria-core-repair-doctor-log': true }).length === 1
    );
    expect(hubApi.startHubOp).toHaveBeenCalledWith({ action: 'doctor' });
    const log = h.renderer.root.findByProps({ 'data-oria-core-repair-doctor-log': true });
    expect(textOf(log)).toContain('all checks passed');
    h.unmount();
  });

  it('shows the launch failure verbatim when ops are unavailable', async () => {
    (hubApi.startHubOp as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('Oria Core ops actions are not available in this shell')
    );
    const h = render();
    const button = h.renderer.root.findByProps({ 'data-oria-core-repair-doctor': true });
    await act(async () => {
      button.props.onClick();
    });
    await waitFor(() => textOf(h.renderer.root).includes('not available'));
    expect(
      h.renderer.root.findAllByProps({ 'data-oria-core-repair-doctor-log': true })
    ).toHaveLength(0);
    h.unmount();
  });

  it('tails a running doctor until it exits', async () => {
    vi.useFakeTimers();
    let polls = 0;
    (hubApi.startHubOp as ReturnType<typeof vi.fn>).mockResolvedValue({
      action: 'doctor',
      running: true,
      pid: 100,
      startedAt: '2026-08-18T00:00:00.000Z',
      exitCode: null,
      error: null,
      archive: null,
      lines: ['=== doctor started ==='],
    });
    (hubApi.getHubOpStatus as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      polls += 1;
      const done = polls > 1;
      return {
        action: 'doctor',
        running: !done,
        pid: done ? null : 100,
        startedAt: '2026-08-18T00:00:00.000Z',
        exitCode: done ? 0 : null,
        error: null,
        archive: null,
        lines: [done ? 'diagnosis complete' : 'checking…'],
      };
    });

    const h = render();
    const button = h.renderer.root.findByProps({ 'data-oria-core-repair-doctor': true });
    await act(async () => {
      button.props.onClick();
    });
    await act(async () => {
      vi.advanceTimersByTime(1_300);
    });
    await act(async () => {
      vi.advanceTimersByTime(1_300);
    });
    await waitFor(() => textOf(h.renderer.root).includes('diagnosis complete'));
    h.unmount();
  });

  it('renders crash forensics evidence when the status carries it', () => {
    const h = render({ ...crashedStatus, lastCrash: forensicsFixture, restartAttempt: 0 });
    const text = textOf(h.renderer.root);
    expect(text).toContain('崩溃取证（最近一次）');
    expect(text).toContain('已自动恢复 3 次，均失败');
    expect(text).toContain('退出码: 9');
    expect(text).toContain('信号: SIGSEGV');
    expect(text).toContain('运行时间: 45s');
    expect(text).toContain('最近 RPC: session.list');
    expect(
      h.renderer.root.findAllByProps({ 'data-oria-core-repair-forensics': true })
    ).toHaveLength(1);
    const log = h.renderer.root.findByProps({ 'data-oria-core-repair-forensics-log': true });
    expect(textOf(log)).toContain('RuntimeError: boom');
    h.unmount();
  });

  it('omits the forensics block when no crash evidence is present', () => {
    const h = render();
    expect(
      h.renderer.root.findAllByProps({ 'data-oria-core-repair-forensics': true })
    ).toHaveLength(0);
    expect(textOf(h.renderer.root)).not.toContain('崩溃取证');
    h.unmount();
  });

  it.each([
    ['zh', '已崩溃', '不可用', '退出码', '信号'],
    ['en', 'Crashed', 'Invalid', 'Exit', 'Signal'],
  ])(
    'loads and localizes the persisted crash history in %s',
    async (language, crashed, invalid, exit, signal) => {
      (hubApi.getCrashForensics as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
        forensicsFixture,
        {
          ...forensicsFixture,
          id: 'second',
          state: 'invalid',
          failure: { ...forensicsFixture.failure, exitCode: 7 },
        },
      ]);
      const h = render(crashedStatus, language);
      const toggle = h.renderer.root.findByProps({
        'data-oria-core-repair-forensics-toggle': true,
      });
      await act(async () => {
        toggle.props.onClick();
      });
      await waitFor(
        () =>
          h.renderer.root.findAllByProps({ 'data-oria-core-repair-forensics-history': true })
            .length === 1
      );
      expect(hubApi.getCrashForensics).toHaveBeenCalledWith({ limit: 5 });
      const history = textOf(
        h.renderer.root.findByProps({ 'data-oria-core-repair-forensics-history': true })
      );
      expect(history).toContain(`· ${crashed} · ORIA_CORE_PROCESS_EXIT · ${exit} 9`);
      expect(history).toContain(`· ${invalid} · ORIA_CORE_PROCESS_EXIT · ${exit} 7`);
      expect(history).toContain(`${signal} SIGSEGV`);
      h.unmount();
    }
  );

  it('shows an empty-state row when the persisted log has no records', async () => {
    const h = render();
    const toggle = h.renderer.root.findByProps({ 'data-oria-core-repair-forensics-toggle': true });
    await act(async () => {
      toggle.props.onClick();
    });
    await waitFor(
      () =>
        h.renderer.root.findAllByProps({ 'data-oria-core-repair-forensics-history': true })
          .length === 1
    );
    expect(
      textOf(h.renderer.root.findByProps({ 'data-oria-core-repair-forensics-history': true }))
    ).toContain('暂无持久化崩溃记录');
    h.unmount();
  });

  it('shows the failed-restore stopped banner with start and restore-another actions', async () => {
    const initialize = vi.fn(async () => ({ ok: true }));
    const startGateway = vi.fn(async () => ({ ok: true }));
    const status = vi.fn(async () => ({
      initialized: true,
      busy: false,
      sourceAvailable: true,
      backups: [{ id: 'backup-id', createdAt: 1, schema: 32, pinned: false }],
    }));
    Object.assign(window.electronAPI, {
      oriaCoreInitialization: { status, initialize, startGateway },
    });
    const h = render({ ...crashedStatus, stopReason: 'restore-failed' });
    try {
      const text = textOf(h.renderer.root);
      expect(text).toContain('已停止');
      expect(text).toContain('恢复失败');
      expect(text).toContain('启动 Oria Core');
      expect(text).toContain('换一个备份恢复');
      expect(
        h.renderer.root.findAllByProps({ 'data-oria-core-repair-stopped-banner': true })
      ).toHaveLength(1);
      // Start runs the gateway start IPC — never the REST sidecar restart.
      const start = h.renderer.root.findByProps({ 'data-oria-core-start-gateway': true });
      await act(async () => {
        await start.props.onClick();
      });
      expect(startGateway).toHaveBeenCalledOnce();
      expect(hubApi.startHubOp).not.toHaveBeenCalled();
      // Restore-another opens the inline backup list and restores the selection.
      const other = h.renderer.root.findByProps({ 'data-oria-core-restore-other': true });
      await act(async () => {
        await other.props.onClick();
      });
      await waitFor(() => textOf(h.renderer.root).includes('schema 32'));
      const row = h.renderer.root.findByProps({ 'data-oria-core-gateway-restore': 'backup-id' });
      await act(async () => {
        await row.props.onClick();
      });
      expect(initialize).toHaveBeenCalledWith({ mode: 'restore', backupId: 'backup-id' });
    } finally {
      h.unmount();
    }
  });

  it('disables the stopped-banner actions while a restore is in flight', async () => {
    let resolveInitialize: ((value: unknown) => void) | undefined;
    const initialize = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveInitialize = resolve;
        })
    );
    const status = vi.fn(async () => ({
      initialized: true,
      busy: false,
      sourceAvailable: true,
      backups: [{ id: 'backup-id', createdAt: 1, schema: 32, pinned: false }],
    }));
    Object.assign(window.electronAPI, {
      oriaCoreInitialization: {
        status,
        initialize,
        startGateway: vi.fn(async () => ({ ok: true })),
      },
    });
    const h = render({ ...crashedStatus, stopReason: 'restore-failed' });
    try {
      const other = h.renderer.root.findByProps({ 'data-oria-core-restore-other': true });
      await act(async () => {
        await other.props.onClick();
      });
      await waitFor(() => textOf(h.renderer.root).includes('schema 32'));
      const row = h.renderer.root.findByProps({ 'data-oria-core-gateway-restore': 'backup-id' });
      await act(async () => {
        row.props.onClick();
      });
      expect(
        h.renderer.root.findByProps({ 'data-oria-core-start-gateway': true }).props.disabled
      ).toBe(true);
      expect(
        h.renderer.root.findByProps({ 'data-oria-core-restore-other': true }).props.disabled
      ).toBe(true);
      await act(async () => {
        resolveInitialize!({ ok: false, code: 'RESTORE_FAILED' });
      });
      await waitFor(
        () => !h.renderer.root.findByProps({ 'data-oria-core-start-gateway': true }).props.disabled
      );
    } finally {
      h.unmount();
    }
  });

  it('disables the stopped-banner actions under reported maintenance', async () => {
    const status = vi.fn(async () => ({
      initialized: true,
      busy: true,
      sourceAvailable: true,
      backups: [],
    }));
    Object.assign(window.electronAPI, {
      oriaCoreInitialization: {
        status,
        initialize: vi.fn(),
        startGateway: vi.fn(async () => ({ ok: true })),
      },
    });
    const h = render({ ...crashedStatus, stopReason: 'restore-failed' });
    try {
      await waitFor(() => textOf(h.renderer.root).includes('有其他维护操作正在进行'));
      expect(
        h.renderer.root.findByProps({ 'data-oria-core-start-gateway': true }).props.disabled
      ).toBe(true);
      expect(
        h.renderer.root.findByProps({ 'data-oria-core-restore-other': true }).props.disabled
      ).toBe(true);
    } finally {
      h.unmount();
    }
  });

  it('clears the stopped-banner maintenance tip as soon as status reports idle (R10B-D03)', async () => {
    let busy = true;
    const status = vi.fn(async () => ({
      initialized: true,
      busy,
      sourceAvailable: true,
      backups: [],
    }));
    const statusListeners: Array<(status: unknown) => void> = [];
    Object.assign(window.electronAPI, {
      oriaCoreInitialization: {
        status,
        initialize: vi.fn(),
        startGateway: vi.fn(async () => ({ ok: true })),
      },
    });
    Object.assign(window.electronAPI.oriaCore, {
      onStatus: (listener: (status: unknown) => void) => {
        statusListeners.push(listener);
        return () => {
          const index = statusListeners.indexOf(listener);
          if (index >= 0) statusListeners.splice(index, 1);
        };
      },
    });
    const h = render({ ...crashedStatus, state: 'stopped', stopReason: 'import-failed' });
    try {
      await waitFor(() => textOf(h.renderer.root).includes('有其他维护操作正在进行'));
      busy = false;
      // A same-stopReason status event (the second SESSION_LIMIT reimport
      // does not change stopReason) must still refresh the tip immediately,
      // without waiting for the 1s poll.
      await act(async () => {
        for (const listener of statusListeners) {
          listener({ state: 'stopped', stopReason: 'import-failed' });
        }
      });
      await waitFor(() => !textOf(h.renderer.root).includes('有其他维护操作正在进行'));
      expect(
        h.renderer.root.findByProps({ 'data-oria-core-start-gateway': true }).props.disabled
      ).toBe(false);
    } finally {
      h.unmount();
    }
  });

  it('keeps a stopped-banner restore result on the repair page after the banner unmounts (R8B-GUI-01 G1)', async () => {
    const NEW_UUID = 'e66ec0fb-1f2e-4a3b-9c8d-0a1b2c3d4e5f';
    const oldFailure = zh['settings.oriaCoreInit.error.RESTORE_FAILED'];
    let resolveBannerRestore: ((value: unknown) => void) | undefined;
    const initialize = vi
      .fn()
      // Leg 1 (the recorded repro): a corrupt backup fails on the legacy
      // compatibility backup list and leaves its failure text behind.
      .mockResolvedValueOnce({ ok: false, code: 'RESTORE_FAILED' })
      // Leg 2: the stopped banner restores a different backup — deferred so the
      // status transition can unmount the banner before the restore settles.
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveBannerRestore = resolve;
          })
      );
    let instances: Array<{ id: string; original: boolean; active: boolean }> = [
      { id: 'original-uuid', original: true, active: true },
    ];
    let recoveredName: string | undefined;
    const status = vi.fn(async () => ({
      initialized: true,
      busy: false,
      sourceAvailable: true,
      backups: [
        { id: 'backup-bad', createdAt: 2, schema: 33, pinned: false },
        { id: 'backup-good', createdAt: 1, schema: 32, pinned: false },
      ],
      instances,
      recoveredName,
    }));
    Object.assign(window.electronAPI, {
      oriaCoreInitialization: {
        status,
        initialize,
        startGateway: vi.fn(async () => ({ ok: true })),
      },
    });
    const h = render({
      ...crashedStatus,
      state: 'invalid',
      failure: { code: 'DOWNGRADE_BLOCKED', message: '数据比内置 Hermes 新' },
      stopReason: 'restore-failed',
    });
    try {
      // Leg 1: fail the legacy-list restore. The obsolete failure text shows
      // and both the compat chrome and the stopped banner stay up.
      await waitFor(() => textOf(h.renderer.root).includes('schema 33'));
      const legacyRow = h.renderer.root
        .findAllByType('button')
        .find((node) => textOf(node).includes('schema 33'))!;
      await act(async () => {
        await legacyRow.props.onClick();
      });
      await waitFor(() => textOf(h.renderer.root).includes(oldFailure));
      expect(initialize).toHaveBeenNthCalledWith(1, { mode: 'restore', backupId: 'backup-bad' });
      expect(
        h.renderer.root.findAllByProps({ 'data-oria-core-repair-stopped-banner': true })
      ).toHaveLength(1);

      // Leg 2: restore the good backup from the stopped banner — no manual
      // refresh afterwards.
      const other = h.renderer.root.findByProps({ 'data-oria-core-restore-other': true });
      await act(async () => {
        await other.props.onClick();
      });
      await waitFor(
        () =>
          h.renderer.root.findAllByProps({ 'data-oria-core-gateway-restore': 'backup-good' })
            .length === 1
      );
      const bannerRow = h.renderer.root.findByProps({
        'data-oria-core-gateway-restore': 'backup-good',
      });
      await act(async () => {
        void bannerRow.props.onClick();
      });
      expect(initialize).toHaveBeenNthCalledWith(2, { mode: 'restore', backupId: 'backup-good' });
      // The production transition: a successful restore clears stopReason, so
      // invalid/restore-failed becomes invalid/no reason and the banner
      // unmounts before the child's continuation runs.
      recoveredName = `hermes-recovered-${NEW_UUID}`;
      instances = [...instances, { id: NEW_UUID, original: false, active: false }];
      h.rerender({
        ...crashedStatus,
        state: 'invalid',
        failure: { code: 'DOWNGRADE_BLOCKED', message: '数据比内置 Hermes 新' },
      });
      expect(
        h.renderer.root.findAllByProps({ 'data-oria-core-repair-stopped-banner': true })
      ).toHaveLength(0);
      await act(async () => {
        resolveBannerRestore!({ ok: true });
      });

      // The settled success lands on the repair page despite the removed
      // banner: a fresh success result replaces the obsolete failure…
      await waitFor(() => textOf(h.renderer.root).includes('已创建独立恢复实例'));
      const text = textOf(h.renderer.root);
      expect(text).toContain(`已创建独立恢复实例：hermes-recovered-${NEW_UUID}`);
      expect(text).not.toContain(oldFailure);
      // …and the stale compat prompt clears with it (restored flag).
      expect(text).not.toContain('保留最新实例');
      // The recovery list reloads: the new UUID is listed — the row shows the
      // UUID only, never the hermes-recovered- filesystem prefix.
      await waitFor(() =>
        textOf(h.renderer.root.findByProps({ 'data-oria-core-recovery-instances': true })).includes(
          NEW_UUID
        )
      );
      const panel = textOf(
        h.renderer.root.findByProps({ 'data-oria-core-recovery-instances': true })
      );
      expect(panel).toContain(NEW_UUID);
      expect(panel).not.toContain('hermes-recovered-');
    } finally {
      h.unmount();
    }
  });

  it('shows the latest import report with warnings and the skipped list', () => {
    setOriaCoreImportResult({
      status: 'success',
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
    });
    const h = render();
    try {
      const panel = textOf(
        h.renderer.root.findByProps({ 'data-oria-core-repair-import-result': true })
      );
      expect(panel).toContain('最近一次导入结果');
      expect(panel).toContain('导入已完成。复制 2 个文件');
      expect(panel).toContain('已复制大文件：memories/huge.bin（2.0 GB）');
      expect(panel).toContain('部分历史字段未恢复。');
      expect(panel).toContain('memories/cloud');
      expect(panel).toContain('指向 Oria Core 目录之外的软链接');
      // Viewing the result must never clear it.
      expect(getOriaCoreImportResult()?.status).toBe('success');
    } finally {
      h.unmount();
    }
  });

  it('shows the last import failure message with its sanitized diagnostic line', () => {
    setOriaCoreImportResult({
      status: 'failure',
      code: 'IMPORT_FAILED',
      errorKey: 'settings.oriaCoreInit.error.IMPORT_FAILED',
      diagnostic: 'copy · UNSAFE_PATH · memories',
    });
    const h = render();
    try {
      const panel = textOf(
        h.renderer.root.findByProps({ 'data-oria-core-repair-import-result': true })
      );
      expect(panel).toContain('导入未完成。请检查源目录、兼容性和可用空间后重试。');
      expect(panel).toContain('copy · UNSAFE_PATH · memories');
    } finally {
      h.unmount();
    }
  });

  it('shows the capacity refusal summary for a space failure', () => {
    setOriaCoreImportResult({
      status: 'failure',
      code: 'IMPORT_FAILED',
      errorKey: 'settings.oriaCoreInit.error.IMPORT_FAILED',
      diagnostic: 'space · INSUFFICIENT_SPACE',
      space: { neededBytes: 2 * 1024 ** 3, availableBytes: 512 * 1024 ** 2 },
    });
    const h = render();
    try {
      const panel = textOf(
        h.renderer.root.findByProps({ 'data-oria-core-repair-import-result': true })
      );
      expect(panel).toContain('可用空间不足：需要 2.0 GB，可用 512.0 MB。');
      expect(panel).toContain('space · INSUFFICIENT_SPACE');
    } finally {
      h.unmount();
    }
  });

  it('keeps an in-flight import visible without a dismiss control', () => {
    setOriaCoreImportResult({
      status: 'running',
      progress: { processedFiles: 3, totalFiles: 10, processedBytes: 1024, totalBytes: 4096 },
    });
    const h = render();
    try {
      const panel = textOf(
        h.renderer.root.findByProps({ 'data-oria-core-repair-import-result': true })
      );
      expect(panel).toContain('正在准备独立实例，请勿关闭应用…');
      expect(panel).toContain('正在复制 3 / 10 个文件（1.0 KB / 4.0 KB）…');
      expect(
        h.renderer.root.findAllByProps({ 'data-oria-core-repair-import-dismiss': true })
      ).toHaveLength(0);
    } finally {
      h.unmount();
    }
  });

  it('clears the import result only through its Done control', () => {
    setOriaCoreImportResult({
      status: 'success',
      report: { copiedFiles: 1, archivedFiles: 0, omittedCategories: [] },
    });
    const h = render();
    try {
      const dismiss = h.renderer.root.findByProps({ 'data-oria-core-repair-import-dismiss': true });
      act(() => dismiss.props.onClick());
      expect(getOriaCoreImportResult()).toBeNull();
      expect(
        h.renderer.root.findAllByProps({ 'data-oria-core-repair-import-result': true })
      ).toHaveLength(0);
    } finally {
      h.unmount();
    }
  });

  it('renders the new import-result strings without CJK in English and with Chinese in zh', () => {
    setOriaCoreImportResult({ status: 'success' });
    let enRenderer: RenderedTree | undefined;
    act(() => {
      enRenderer = create(<OriaEngineRepair language="en" status={crashedStatus} error={null} />);
    });
    try {
      const enPanel = textOf(
        enRenderer!.root.findByProps({ 'data-oria-core-repair-import-result': true })
      );
      expect(enPanel).toContain(en['settings.oriaCoreImport.resultTitle']);
      expect(enPanel).toContain(en['settings.oriaCoreImport.finished']);
      expect(enPanel).not.toMatch(/[\u3040-\u30ff\u3400-\u9fff]/);
    } finally {
      act(() => enRenderer?.unmount());
    }
    let zhRenderer: RenderedTree | undefined;
    act(() => {
      zhRenderer = create(<OriaEngineRepair language="zh" status={crashedStatus} error={null} />);
    });
    try {
      const zhPanel = textOf(
        zhRenderer!.root.findByProps({ 'data-oria-core-repair-import-result': true })
      );
      expect(zhPanel).toContain(zh['settings.oriaCoreImport.resultTitle']);
      expect(zhPanel).toContain(zh['settings.oriaCoreImport.finished']);
      expect(zhPanel).toMatch(/[\u3400-\u9fff]/);
    } finally {
      act(() => zhRenderer?.unmount());
    }
  });
});

it('renders compatibility repair and recovery in English without raw Chinese failures', async () => {
  Object.assign(window, {
    electronAPI: {
      oriaCoreInitialization: {
        status: vi.fn(async () => ({ backups: [], instances: [] })),
      },
    },
  });
  let renderer: RenderedTree | undefined;
  await act(async () => {
    renderer = create(
      <OriaEngineRepair
        language="en"
        status={{
          ...crashedStatus,
          failure: { code: 'DOWNGRADE_BLOCKED', message: '数据库已升级' },
        }}
      />
    );
  });
  const text = textOf(renderer!.root);
  expect(text).toContain('Oria Core data compatibility and backup protection');
  expect(text).toContain('Data was upgraded by a newer Oria Core');
  expect(text).toContain('Recovery instances');
  expect(text).not.toMatch(/[\u3400-\u9fff]/);
  act(() => renderer!.unmount());
});
