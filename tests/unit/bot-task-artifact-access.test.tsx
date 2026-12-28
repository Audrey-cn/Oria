import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BotTaskRecord } from '../../electron/modules/bot-task-ledger/types';
import { BotTaskDeliveryCard } from '../../src/modules/bot-shell/components/BotTaskDeliveryCard';
import { classifyTaskArtifactAccess } from '../../src/modules/bot-shell/model/taskArtifactAccess';

const owner = {
  sessionId: 'bot-session',
  cwd: '/Users/example/proj',
  backend: 'codex-cli',
} as const;

function delivered(over: Partial<BotTaskRecord> = {}, artifacts = ['/Users/example/proj/out.md']) {
  return {
    id: 'd1',
    botId: 'b1',
    sessionId: 'bot-session',
    cwd: '/Users/example/proj',
    title: '夜间重构',
    prompt: 'refactor',
    tier: 'long',
    backend: 'codex-cli',
    status: 'completed',
    budget: { maxDurationMs: 1, maxRetries: 1, checkpointIntervalMs: 1 },
    createdAt: 1,
    updatedAt: 1,
    retryCount: 0,
    approvals: [],
    tokenUsage: { input: 0, output: 0, total: 0 },
    eventSeq: 0,
    delivery: {
      summary: '完成',
      artifacts,
      pendingApprovals: [],
      durationMs: 1000,
      tokenUsage: { input: 0, output: 0, total: 0 },
      deliveredAt: 5,
      acknowledgedAt: null,
    },
    ...over,
  } as BotTaskRecord;
}

let resolvePreviewTarget: ReturnType<typeof vi.fn>;
let browserViewClose: ReturnType<typeof vi.fn>;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetModules();
});

function stubPreview() {
  resolvePreviewTarget = vi.fn(async (arg: { target: string; sessionId: string }) => {
    if (arg.target.endsWith('moved.md')) throw new Error('File is missing or was moved.');
    return { kind: 'file', path: arg.target, previewKind: 'text', content: '# out' };
  });
  browserViewClose = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal('electronAPI', {
    oriaCore: { resolvePreviewTarget },
    browserView: {
      open: vi.fn(async () => ({ ok: true })),
      setBounds: vi.fn(async () => ({ ok: true })),
      close: browserViewClose,
    },
  });
}

describe('classifyTaskArtifactAccess', () => {
  it('binds a local artifact to the task’s own session', () => {
    expect(
      classifyTaskArtifactAccess(owner, ' /Users/example/proj/out.md ', {
        sessionId: 'bot-session',
      })
    ).toEqual({ state: 'ready', path: '/Users/example/proj/out.md', sessionId: 'bot-session' });
  });

  it.each([
    [{ ...owner, sessionId: undefined }, '/x/a.md', 'no-session'],
    [{ ...owner, cwd: undefined }, '/x/a.md', 'no-workspace'],
    [{ ...owner, backend: 'worktree' as const }, '/x/a.md', 'unsafe-artifact'],
    [owner, 'https://example.test/a.html', 'unsafe-artifact'],
    [owner, 'file:///x/a.md', 'unsafe-artifact'],
    [owner, '/Users/example/proj/untrusted.exe', 'unsafe-artifact'],
    [owner, 'a.md', 'not-absolute'],
    [owner, '/x/a.md', 'session-mismatch'],
  ])('refuses %j for %s (%s)', (task, artifact, issue) => {
    const access = classifyTaskArtifactAccess(task, artifact, {
      sessionId: issue === 'session-mismatch' ? 'other-window-session' : 'bot-session',
    });
    expect(access).toEqual({ state: 'blocked', issue, original: artifact });
  });
});

describe('inbox delivery artifacts', () => {
  it('never reads on render and opens through the original session only on click', async () => {
    stubPreview();
    render(<BotTaskDeliveryCard task={delivered()} onAcknowledge={vi.fn()} />);
    expect(resolvePreviewTarget).not.toHaveBeenCalled();
    expect(screen.getByText('/Users/example/proj/out.md')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'out.md' }));
    expect(await screen.findByRole('heading', { name: 'out' })).toBeTruthy();
    expect(resolvePreviewTarget).toHaveBeenCalledWith({
      target: '/Users/example/proj/out.md',
      sessionId: 'bot-session',
    });
  });

  it('offers an explicit local page preview for HTML rows without reading on render', async () => {
    stubPreview();
    resolvePreviewTarget.mockResolvedValue({
      kind: 'url',
      source: '/Users/example/proj/site/index.html',
      label: 'index.html',
      url: 'http://127.0.0.1:5173/preview/index.html',
    });
    render(
      <BotTaskDeliveryCard
        task={delivered({}, ['/Users/example/proj/site/index.html'])}
        onAcknowledge={vi.fn()}
      />
    );
    expect(resolvePreviewTarget).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '预览网页' })).toBeTruthy();
    expect(screen.getByText(/加载同一项目的图片和样式/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /文件预览 · index.html/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '预览网页' }));
    expect(resolvePreviewTarget).toHaveBeenCalledWith({
      sessionId: 'bot-session',
      target: '/Users/example/proj/site/index.html',
      preferBrowser: true,
    });
    expect(await screen.findByRole('dialog', { name: '本机网页预览' })).toBeTruthy();
  });

  it('does not offer project-page actions on non-HTML rows', () => {
    stubPreview();
    render(
      <BotTaskDeliveryCard
        task={delivered({}, ['/Users/example/proj/notes.md'])}
        onAcknowledge={vi.fn()}
      />
    );
    expect(screen.queryByRole('button', { name: '预览网页' })).toBeNull();
    expect(screen.queryByText(/此环境不支持内置浏览器网页预览/)).toBeNull();
  });

  it('rejects a non-local page preview URL and falls back to file preview', async () => {
    stubPreview();
    resolvePreviewTarget.mockResolvedValue({
      kind: 'url',
      source: '/Users/example/proj/site/index.html',
      label: 'index.html',
      url: 'https://example.test/index.html',
    });
    render(
      <BotTaskDeliveryCard
        task={delivered({}, ['/Users/example/proj/site/index.html'])}
        onAcknowledge={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '预览网页' }));
    expect(await screen.findByText(/无法确认本机网页预览地址/)).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: '本机网页预览' })).toBeNull();
  });

  it('destroys the dedicated browserView scope when the page preview closes', async () => {
    stubPreview();
    resolvePreviewTarget.mockResolvedValue({
      kind: 'url',
      source: '/Users/example/proj/site/index.html',
      label: 'index.html',
      url: 'http://localhost:5173/preview/index.html',
    });
    render(
      <BotTaskDeliveryCard
        task={delivered({}, ['/Users/example/proj/site/index.html'])}
        onAcknowledge={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: '预览网页' }));
    fireEvent.click(await screen.findByRole('button', { name: '关闭网页预览' }));
    expect(browserViewClose).toHaveBeenCalledWith({
      scopeId: expect.stringMatching(/^oria-core-preview:bot-session:bot-task-page-.+/),
    });
    expect(screen.queryByRole('dialog', { name: '本机网页预览' })).toBeNull();
  });

  it('explains a moved file and keeps the original path for re-locating', async () => {
    stubPreview();
    render(
      <BotTaskDeliveryCard
        task={delivered({}, ['/Users/example/proj/moved.md'])}
        onAcknowledge={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'moved.md' }));
    expect(await screen.findByText(/文件不存在或已被移动/)).toBeTruthy();
    expect(screen.getByText('/Users/example/proj/moved.md')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('requires a verified file and provides a return route on lost access', async () => {
    stubPreview();
    resolvePreviewTarget.mockResolvedValueOnce(undefined);
    const back = vi.fn();
    render(<BotTaskDeliveryCard task={delivered()} onJump={back} onAcknowledge={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'out.md' }));
    expect(await screen.findByText(/无法核对访问权限/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '回到原会话重新定位' }));
    expect(back).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('blocks artifacts without a trusted original session and explains how to go back', () => {
    stubPreview();
    render(
      <BotTaskDeliveryCard
        task={delivered({ sessionId: undefined })}
        language="en"
        onAcknowledge={vi.fn()}
      />
    );
    expect(screen.queryByRole('button', { name: 'out.md' })).toBeNull();
    expect(screen.getByText('Not openable')).toBeTruthy();
    expect(screen.getByText(/no recorded session/)).toBeTruthy();
    expect(screen.getByText('/Users/example/proj/out.md')).toBeTruthy();
    expect(resolvePreviewTarget).not.toHaveBeenCalled();
  });

  it('does not silently fall back to the current conversation for URLs or other backends', () => {
    stubPreview();
    render(
      <BotTaskDeliveryCard
        task={delivered({ backend: 'worktree' }, ['https://example.test/a.html'])}
        onAcknowledge={vi.fn()}
      />
    );
    expect(screen.queryByRole('button', { name: 'a.html' })).toBeNull();
    expect(screen.getByText(/这个链接、文件类型或来源无法预览/)).toBeTruthy();
    expect(resolvePreviewTarget).not.toHaveBeenCalled();
  });
});
