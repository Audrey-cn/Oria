import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { OpsSettingsSection } from '../../src/modules/oria-shell/components/OpsSettingsSection';
import { ConversationLoading } from '../../src/modules/oria-shell/components/ConversationLoading';
import {
  OriaEngineStoppedPanel,
  shouldShowOriaCoreStoppedPanel,
} from '../../src/features/oria-engine-recovery';
import { OriaEngineRepair } from '../../src/modules/oria-shell/components/OriaEngineRepair';
import { RuntimeStartingNotice } from '../../src/modules/oria-shell/components/RuntimeStartingNotice';
import { RuntimeStoppedNotice } from '../../src/modules/oria-shell/components/RuntimeStoppedNotice';
import { resetOriaCoreImportResultForTests } from '../../src/modules/oria-shell/model/oriaCoreImportResultStore';
import type { OriaCoreRuntimeStatusView } from '../../src/modules/oria-shell/model/types';
import { en } from '../../src/shared/i18n/locales/en';
import { zh } from '../../src/shared/i18n/locales/zh';

/** Kana + CJK ideographs in user-visible DOM text. Comments/ASCII are out of scope. */
const CJK = /[\u3040-\u30ff\u3400-\u9fff]/;

type JsonNode = ReturnType<RenderedTree['toJSON']>;

function textOf(node: JsonNode): string {
  if (node == null || typeof node === 'number') return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(textOf).join('\n');
  return (node.children ?? []).map(textOf).join('\n');
}

/** Text of a marked diagnostic region (raw details kept verbatim). */
function textIn(node: JsonNode, marker: string): string {
  if (node == null || typeof node === 'number') return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map((child) => textIn(child, marker)).join('\n');
  if ((node.props as Record<string, unknown>)[marker] !== undefined) return textOf(node);
  return (node.children ?? []).map((child) => textIn(child, marker)).join('\n');
}

/** Chrome text: everything outside the marked diagnostic regions. */
function textOutside(node: JsonNode, marker: string): string {
  if (node == null || typeof node === 'number') return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map((child) => textOutside(child, marker)).join('\n');
  if ((node.props as Record<string, unknown>)[marker] !== undefined) return '';
  return (node.children ?? []).map((child) => textOutside(child, marker)).join('\n');
}

let renderer: RenderedTree;
beforeEach(() => resetOriaCoreImportResultForTests());
afterEach(() => {
  act(() => renderer?.unmount());
  vi.useRealTimers();
});

function installOpsApi() {
  const initialization = {
    status: vi.fn(async () => ({ initialized: true, busy: false, sourceAvailable: true })),
    initialize: vi.fn(async () => ({ ok: true })),
    setBackupPinned: vi.fn(),
    startGateway: vi.fn(async () => ({ ok: true })),
  };
  const oriaCore = {
    startHubOp: vi.fn(),
    getHubOpStatus: vi.fn(),
  };
  Object.assign(window, { electronAPI: { oriaCoreInitialization: initialization, oriaCore } });
  return { initialization, oriaCore };
}

function importButton() {
  return renderer.root
    .findAllByType('button')
    .find((button) => button.children.join('') === en['settings.oriaCoreInit.import'])!;
}

it('shows the English import action without raw operation controls', async () => {
  const { oriaCore } = installOpsApi();
  await act(async () => {
    renderer = create(<OpsSettingsSection language="en" />);
  });
  const text = textOf(renderer.toJSON());
  expect(text).not.toMatch(CJK);
  expect(renderer.root.findAllByType('pre')).toHaveLength(0);
  expect(renderer.root.findAll((node) => node.props['data-ops-action'])).toHaveLength(0);
  expect(oriaCore.startHubOp).not.toHaveBeenCalled();
  expect(oriaCore.getHubOpStatus).not.toHaveBeenCalled();
  expect(text).toContain(en['settings.oriaCoreInit.settingsTitle']);
});

it('translates the import no-source state without CJK', async () => {
  const { initialization } = installOpsApi();
  initialization.status.mockResolvedValue({
    initialized: true,
    busy: false,
    sourceAvailable: false,
  });
  await act(async () => {
    renderer = create(<OpsSettingsSection language="en" />);
  });
  const text = textOf(renderer.toJSON());
  expect(text).not.toMatch(CJK);
  expect(text).toContain(en['settings.oriaCoreInit.noSource']);
  expect(importButton().props.disabled).toBe(true);
});

it('shows the translated busy state while an import request is in flight', async () => {
  let resolveInitialize!: (value: { ok: true }) => void;
  const { initialization } = installOpsApi();
  initialization.initialize.mockImplementation(
    () =>
      new Promise<{ ok: true }>((resolve) => {
        resolveInitialize = resolve;
      })
  );
  await act(async () => {
    renderer = create(<OpsSettingsSection language="en" />);
  });
  await act(async () => importButton().props.onClick());
  const text = textOf(renderer.toJSON());
  expect(text).toContain(en['settings.oriaCoreInit.busy']);
  expect(text).not.toMatch(CJK);
  expect(importButton().props.disabled).toBe(true);
  await act(async () => {
    resolveInitialize({ ok: true });
  });
  expect(textOf(renderer.toJSON())).not.toContain(en['settings.oriaCoreInit.busy']);
});

it('translates a coded import failure instead of raw Chinese on the error field', async () => {
  const { initialization } = installOpsApi();
  initialization.initialize.mockResolvedValueOnce({
    ok: false,
    code: 'BUSY',
    error: '导入正在进行中。',
  } as never);
  await act(async () => {
    renderer = create(<OpsSettingsSection language="en" />);
  });
  await act(async () => importButton().props.onClick());
  const text = textOf(renderer.toJSON());
  expect(text).toContain(en['settings.oriaCoreInit.error.BUSY']);
  expect(text).not.toContain('导入正在进行中。');
  expect(text).not.toMatch(CJK);
});

it('shows the translated import error for a raw Chinese rejection', async () => {
  const { initialization } = installOpsApi();
  initialization.initialize.mockRejectedValueOnce(new Error('导入失败：内部错误'));
  await act(async () => {
    renderer = create(<OpsSettingsSection language="en" />);
  });
  await act(async () => importButton().props.onClick());
  const text = textOf(renderer.toJSON());
  expect(text).toContain(en['settings.oriaCoreInit.importError']);
  expect(text).not.toContain('导入失败');
  expect(text).not.toMatch(CJK);
});

it('translates the import report with interpolated counts without CJK', async () => {
  const { initialization } = installOpsApi();
  initialization.initialize.mockResolvedValueOnce({
    ok: true,
    report: {
      copiedFiles: 12,
      archivedFiles: 3,
      omittedCategories: ['oauth'],
      keptConflicts: 2,
      history: {
        importedSessions: 8,
        skippedSessions: 1,
        conflictSessions: 2,
        completeness: 'partial',
      },
    },
  } as never);
  await act(async () => {
    renderer = create(<OpsSettingsSection language="en" />);
  });
  await act(async () => importButton().props.onClick());
  const text = textOf(renderer.toJSON());
  expect(text).not.toMatch(CJK);
  expect(text).toContain(
    en['settings.oriaCoreInit.report'].replace('{copied}', '12').replace('{archived}', '3')
  );
  expect(text).toContain(
    en['settings.oriaCoreInit.historyReport']
      .replace('{imported}', '8')
      .replace('{skipped}', '1')
      .replace('{conflicts}', '2')
  );
  expect(text).toContain(en['settings.oriaCoreInit.partial']);
  expect(text).toContain(en['settings.oriaCoreInit.conflictReport'].replace('{count}', '2'));
  expect(text).toContain(en['settings.oriaCoreInit.done']);
});

it('renders the auto-restart and starting notices in English without CJK', async () => {
  await act(async () => {
    renderer = create(
      <RuntimeStartingNotice
        language="en"
        restarting
        attempt={3}
        version="1.2.3"
        onOpenRuntimeSettings={() => {}}
      />
    );
  });
  let text = textOf(renderer.toJSON());
  expect(text).not.toMatch(CJK);
  expect(en['shell.oriaCoreRuntime.restarting']).toContain('{attempt}');
  expect(text).toContain('(attempt 3)'); // interpolation, not concatenation
  expect(text).not.toContain('{attempt}');
  expect(text).toContain(en['oriaCore.openRuntimeSettings']);
  await act(async () => {
    renderer.update(
      <RuntimeStartingNotice
        language="en"
        restarting={false}
        attempt={1}
        version="1.2.3"
        onOpenRuntimeSettings={() => {}}
      />
    );
  });
  text = textOf(renderer.toJSON());
  expect(text).not.toMatch(CJK);
  expect(en['shell.oriaCoreRuntime.starting']).toContain('{version}');
  expect(text).toContain('Starting Oria Core 1.2.3');
});

it('translates the conversation Suspense fallback in English and keeps the zh copy', async () => {
  await act(async () => {
    renderer = create(<ConversationLoading language="en" />);
  });
  let text = textOf(renderer.toJSON());
  expect(text).not.toMatch(CJK);
  expect(text).toContain(en['shell.oriaCoreRuntime.loadingConversation']);
  await act(async () => {
    renderer.update(<ConversationLoading language="zh" />);
  });
  text = textOf(renderer.toJSON());
  expect(text).toContain('正在加载对话');
  expect(zh['shell.oriaCoreRuntime.loadingConversation']).toBe('正在加载对话…');
});

it('keeps the Chinese copy in zh for import and the recovery notice', async () => {
  installOpsApi();
  await act(async () => {
    renderer = create(<OpsSettingsSection language="zh" />);
  });
  const opsText = textOf(renderer.toJSON());
  expect(opsText).toContain(zh['settings.oriaCoreInit.settingsTitle']);
  expect(opsText).not.toContain('运维操作');
  act(() => renderer.unmount());
  await act(async () => {
    renderer = create(
      <RuntimeStartingNotice
        language="zh"
        restarting
        attempt={2}
        version="1.2.3"
        onOpenRuntimeSettings={() => {}}
      />
    );
  });
  const noticeText = textOf(renderer.toJSON());
  expect(noticeText).toContain('正在自动恢复');
  expect(noticeText).toContain('2');
  expect(noticeText).not.toContain('{attempt}');
});

it('renders Hermes runtime repair in English without CJK', async () => {
  Object.assign(window, {
    electronAPI: {
      oriaCoreInitialization: {
        status: vi.fn(async () => ({ backups: [], instances: [] })),
        initialize: vi.fn(async () => ({ ok: true })),
      },
      oriaCore: {
        startHubOp: vi.fn(),
        getHubOpStatus: vi.fn(),
        getCrashForensics: vi.fn(async () => []),
        revalidateConnection: vi.fn(async () => ({ ok: true, rebuilt: false })),
      },
    },
  });
  const status: OriaCoreRuntimeStatusView = {
    state: 'crashed',
    version: '1.2.3',
    commit: 'fixture-commit',
    failure: { code: 'ORIA_CORE_EXITED', message: 'gateway exited with code 1' },
  };
  await act(async () => {
    renderer = create(<OriaEngineRepair language="en" status={status} error={null} />);
  });
  const text = textOf(renderer.toJSON());
  expect(text).not.toMatch(CJK);
  expect(text).toContain(en['settings.oriaCoreRepair.eyebrow']);
});

it('shows repair action failures as translated summaries with the raw diagnosis in marked details', async () => {
  const startHubOp = vi.fn();
  const getHubOpStatus = vi.fn();
  const getCrashForensics = vi.fn(async () => []);
  const revalidateConnection = vi.fn(async () => ({ ok: true, rebuilt: false }));
  Object.assign(window, {
    electronAPI: {
      oriaCoreInitialization: {
        status: vi.fn(async () => ({
          initialized: true,
          busy: false,
          sourceAvailable: true,
          backups: [],
          instances: [],
        })),
        initialize: vi.fn(async () => ({ ok: true })),
      },
      oriaCore: { startHubOp, getHubOpStatus, getCrashForensics, revalidateConnection },
    },
  });
  const status: OriaCoreRuntimeStatusView = {
    state: 'crashed',
    version: '1.2.3',
    commit: 'fixture-commit',
    failure: { code: 'ORIA_CORE_EXITED', message: '内核异常退出' },
  };
  await act(async () => {
    renderer = create(<OriaEngineRepair language="en" status={status} error={null} />);
  });
  // Non-classified failure: translated summary as chrome, raw message retained
  // verbatim inside the marked diagnostic region.
  expect(textIn(renderer.toJSON(), 'data-oria-core-repair-error-detail')).toContain('内核异常退出');
  let chrome = textOutside(renderer.toJSON(), 'data-oria-core-repair-error-detail');
  expect(chrome).toContain(en['shell.oriaCoreRepair.failureSummary']);
  expect(chrome).not.toMatch(CJK);
  // Doctor launch failure with a Chinese Error.message.
  startHubOp.mockRejectedValueOnce(new Error('诊断启动失败：内部错误'));
  await act(async () => {
    renderer.root.findByProps({ 'data-oria-core-repair-doctor': true }).props.onClick();
  });
  expect(textIn(renderer.toJSON(), 'data-oria-core-repair-error-detail')).toContain('诊断启动失败');
  chrome = textOutside(renderer.toJSON(), 'data-oria-core-repair-error-detail');
  expect(chrome).toContain(en['shell.oriaCoreRepair.actionFailed']);
  expect(chrome).not.toMatch(CJK);
  // Forensics history load failure.
  getCrashForensics.mockRejectedValueOnce(new Error('读取崩溃记录失败'));
  await act(async () => {
    renderer.root.findByProps({ 'data-oria-core-repair-forensics-toggle': true }).props.onClick();
  });
  expect(textIn(renderer.toJSON(), 'data-oria-core-repair-error-detail')).toContain(
    '读取崩溃记录失败'
  );
  chrome = textOutside(renderer.toJSON(), 'data-oria-core-repair-error-detail');
  expect(chrome).toContain(en['shell.oriaCoreRepair.actionFailed']);
  expect(chrome).not.toMatch(CJK);
  // Revalidate connection failure.
  revalidateConnection.mockRejectedValueOnce(new Error('连接检测失败：超时'));
  await act(async () => {
    renderer.root.findByProps({ 'data-oria-core-repair-revalidate': true }).props.onClick();
  });
  expect(textIn(renderer.toJSON(), 'data-oria-core-repair-error-detail')).toContain('连接检测失败');
  chrome = textOutside(renderer.toJSON(), 'data-oria-core-repair-error-detail');
  expect(chrome).toContain(en['shell.oriaCoreRepair.actionFailed']);
  expect(chrome).not.toMatch(CJK);
});

it('puts the raw error prop in marked details under a translated summary', async () => {
  installOpsApi();
  await act(async () => {
    renderer = create(
      <OriaEngineRepair
        language="en"
        status={{ state: 'crashed', version: '1.2.3', commit: 'fixture-commit' }}
        error="内部错误：连接被拒绝"
      />
    );
  });
  expect(textIn(renderer.toJSON(), 'data-oria-core-repair-error-detail')).toContain('连接被拒绝');
  const chrome = textOutside(renderer.toJSON(), 'data-oria-core-repair-error-detail');
  expect(chrome).toContain(en['shell.oriaCoreRepair.failureSummary']);
  expect(chrome).toContain('UNKNOWN'); // failure code stays visible
  expect(chrome).not.toMatch(CJK);
});

it('en/zh carry matching interpolation parameters for the new copy', () => {
  for (const key of [
    'shell.oriaCoreRuntime.restarting',
    'shell.oriaCoreRuntime.starting',
    'settings.oriaCoreInit.progress',
    'settings.oriaCoreInit.insufficientSpace',
    'settings.oriaCoreInit.largeFileWarning',
    'settings.oriaCoreInit.largeFilesMore',
  ] as const) {
    expect(en[key].match(/\{\w+\}/g)?.sort() ?? []).toEqual(
      zh[key].match(/\{\w+\}/g)?.sort() ?? []
    );
  }
  expect(zh['shell.oriaCoreRuntime.restarting']).toContain('{attempt}');
  expect(zh['shell.oriaCoreRuntime.starting']).toContain('{version}');
});

it('shows the stopped panel for durable stops and restore-failed repair states only', () => {
  expect(shouldShowOriaCoreStoppedPanel({ state: 'stopped' })).toBe(true);
  expect(shouldShowOriaCoreStoppedPanel({ state: 'stopped', stopReason: 'user' })).toBe(true);
  expect(shouldShowOriaCoreStoppedPanel({ state: 'invalid', stopReason: 'restore-failed' })).toBe(
    true
  );
  expect(shouldShowOriaCoreStoppedPanel({ state: 'crashed', stopReason: 'restore-failed' })).toBe(
    true
  );
  expect(shouldShowOriaCoreStoppedPanel({ state: 'invalid' })).toBe(false);
  expect(shouldShowOriaCoreStoppedPanel({ state: 'crashed' })).toBe(false);
  expect(shouldShowOriaCoreStoppedPanel({ state: 'starting' })).toBe(false);
  expect(shouldShowOriaCoreStoppedPanel({ state: 'restarting' })).toBe(false);
  expect(shouldShowOriaCoreStoppedPanel({ state: 'stopping' })).toBe(false);
  expect(shouldShowOriaCoreStoppedPanel({ state: 'ready' })).toBe(false);
});

it('renders the failed-restore stopped banner and notice in English without CJK', async () => {
  installOpsApi();
  await act(async () => {
    renderer = create(
      <RuntimeStoppedNotice
        language="en"
        status={{
          state: 'stopped',
          version: '1.2.3',
          commit: 'fixture',
          stopReason: 'restore-failed',
        }}
        onOpenRuntimeSettings={() => {}}
      />
    );
  });
  const text = textOf(renderer.toJSON());
  expect(text).not.toMatch(CJK);
  expect(text).toContain(en['settings.oriaCoreGateway.stopped']);
  expect(text).toContain(en['settings.oriaCoreGateway.restoreFailed']);
  expect(text).toContain(en['settings.oriaCoreGateway.restoreFailedDesc']);
  expect(text).toContain(en['settings.oriaCoreGateway.start']);
  expect(text).toContain(en['settings.oriaCoreGateway.restoreOther']);
  expect(text).toContain(en['oriaCore.openRuntimeSettings']);
});

it('keeps the Chinese copy in zh for the failed-restore stopped banner', async () => {
  installOpsApi();
  await act(async () => {
    renderer = create(<OriaEngineStoppedPanel language="zh" stopReason="restore-failed" />);
  });
  const text = textOf(renderer.toJSON());
  expect(text).toContain('启动 Oria Core');
  expect(text).toContain('换一个备份恢复');
  expect(text).toContain('已停止');
  expect(text).toContain('恢复失败');
  expect(zh['settings.oriaCoreGateway.start']).toBe('启动 Oria Core');
  expect(zh['settings.oriaCoreGateway.restoreOther']).toBe('换一个备份恢复');
  expect(zh['settings.oriaCoreGateway.stopped']).toContain('已停止');
  expect(zh['settings.oriaCoreGateway.restoreFailed']).toContain('恢复失败');
});
