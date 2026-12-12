import { readFileSync } from 'node:fs';
import { buildProposalDecisionPrompt } from '../../src/shared/lib/proposal';
import { Suspense } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { BotConversationPane } from '../../src/modules/bot-shell/components/BotConversationPane';
import type { BotShellController } from '../../src/modules/bot-shell/hooks/useBotShell';
import { interceptPreviewClose } from '../../src/shared/lib/previewCloseInterceptors';
import { ArtifactPreviewCard } from '../../src/shared/ui/ArtifactPreviewCard';

import {
  persistBotRuntimeInteractive,
  resetBotRuntimePersistence,
} from '../../src/modules/bot-shell/model/botRuntimePersistence';
import { emptyBotInteractiveRuntime } from '../../src/modules/bot-shell/model/botInteractiveCards';
import { loadMessageList } from '../../src/modules/chat-shell';
import { OutputArtifacts } from '../../src/modules/chat-shell/components/OutputArtifacts';
import { OriaCoreConversationMessageList } from '../../src/modules/oria-shell/components/OriaCoreConversationMessageList';
import { OriaCoreDesktopWorkspace } from '../../src/modules/oria-shell/components/OriaCoreDesktopWorkspace';
import { useOriaCoreDesktopSurface } from '../../src/modules/oria-shell/hooks/useOriaCoreDesktopSurface';

import {
  readOriaCoreWorkspaceTopologies,
  writeOriaCoreWorkspaceTopology,
} from '../../src/modules/oria-shell/model/oria-core-workspace-topology';

import { useArtifactRegistry } from '../../src/stores/useArtifactRegistry';

type WatchEvent = { id: string; path: string; url: string };

function previewBridge(files: Record<string, string>, resolvedPaths: Record<string, string> = {}) {
  const listeners = new Set<(event: WatchEvent) => void>();
  const resolvePreviewTarget = vi.fn(async ({ target }: { target: string }) =>
    files[target] === undefined
      ? null
      : {
          kind: 'file',
          source: target,
          path: resolvedPaths[target] ?? target,
          label: target.split('/').at(-1),
          previewKind: 'text',
          language: target.endsWith('.html') ? 'html' : 'markdown',
          byteSize: files[target].length,
          truncated: false,
          content: files[target],
        }
  );
  let nextId = 0;
  const watchPreviewFile = vi.fn(async () => ({ ok: true, id: String(++nextId) }));
  const stopPreviewFileWatch = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal('electronAPI', {
    oriaCore: { resolvePreviewTarget, onEvent: () => () => {} },
    watchPreviewFile,
    stopPreviewFileWatch,
    onPreviewFileChanged: (listener: (event: WatchEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
  return {
    resolvePreviewTarget,
    watchPreviewFile,
    stopPreviewFileWatch,
    change(id: string, path: string) {
      act(() => listeners.forEach((listener) => listener({ id, path, url: path })));
    },
  };
}

function controller(text: string, artifactPaths?: string[]): BotShellController {
  return {
    selectedBot: { id: 'profile:writer', profile: 'writer', displayName: 'Writer', kind: 'direct' },
    activeSessionId: 'stage-session',
    workspace: '/workspace',
    loading: false,
    running: false,
    info: { routines: [], errors: {} },
    drawerTab: null,
    thread: {
      messages: [{ id: 'm1', role: 'assistant', text, artifactPaths }],
      draft: '',
      loaded: true,
      loading: false,
    },
    allCards: [],
    sendPrompt: vi.fn(async () => true),
  } as unknown as BotShellController;
}

afterEach(() => {
  cleanup();
  useArtifactRegistry.getState().clear();
  localStorage.clear();
  resetBotRuntimePersistence();
  vi.unstubAllGlobals();
});

it.each([
  [
    'demo.html',
    '<title>Weekly dashboard</title><h1>Week 42</h1>',
    'Weekly dashboard',
    '页面',
    'Week 42',
  ],
  [
    'notes.md',
    '# Weekly report\n\n> [!IMPORTANT]\n> Activity increased.',
    'Weekly report',
    '报告',
    'Activity increased.',
  ],
  ['sales.csv', 'Region,Total\nEast,"1,200"\nWest,51', 'sales.csv', '数据表', '1,200'],
])(
  'opens the full document from a compact, span-safe card for %s',
  async (file, content, title, label, excerpt) => {
    const path = '/workspace/' + file;
    const bridge = previewBridge({ [path]: content });
    const { container } = render(
      <p>
        Before <ArtifactPreviewCard path={path} language="zh" sessionId="stage-session" /> After
      </p>
    );
    const card = container.querySelector<HTMLElement>('[data-rich-artifact-card]')!;
    const button = within(card).getByRole('button', { name: `预览 ${file}` });
    await waitFor(() =>
      expect(button.querySelector('.artifact-preview-card-name')?.textContent).toBe(title)
    );
    expect(within(card).getByRole('button', { name: '更多操作' })).toBeTruthy();
    expect(within(card).getByText(label)).toBeTruthy();
    expect(card.closest('p')?.textContent).toContain('Before');
    expect(card.textContent).not.toContain(excerpt);
    fireEvent.click(button);
    const dialog = screen.getByRole('dialog');
    await waitFor(() =>
      expect(dialog.querySelector('iframe')?.srcdoc ?? dialog.textContent).toContain(excerpt)
    );
    expect(bridge.resolvePreviewTarget).toHaveBeenCalledWith({
      sessionId: 'stage-session',
      target: path,
    });
  }
);

it('renders localized inline callouts inside a Bot stage Markdown document', async () => {
  const path = '/workspace/report.md';
  previewBridge({ [path]: '# Report\n\n> [!IMPORTANT] **设计总纲**' });
  render(
    <BotConversationPane language="zh" controller={controller(`::preview{file="${path}"}`)} />
  );
  fireEvent.click(await screen.findByRole('button', { name: 'report.md' }));
  const stage = within(await screen.findByRole('region', { name: 'Report' }));
  const label = stage.getByText('重点');
  expect(label.closest('[data-callout="important"]')?.querySelector('strong')?.textContent).toBe(
    '设计总纲'
  );
});

it('watches a relative preview by its authorized path and reloads only for its watch ID', async () => {
  const path = 'notes.md';
  const resolved = '/workspace/notes.md';
  const files = { [path]: '# Before update' };
  const bridge = previewBridge(files, { [path]: resolved });
  const view = render(<ArtifactPreviewCard path={path} language="en" sessionId="stage-session" />);
  await waitFor(() =>
    expect(view.container.querySelector('.artifact-preview-card-name')?.textContent).toContain(
      'Before update'
    )
  );
  await waitFor(() => expect(bridge.watchPreviewFile).toHaveBeenCalledWith(resolved));
  files[path] = '# After update';
  bridge.change('another-watch', resolved);
  expect(bridge.resolvePreviewTarget).toHaveBeenCalledTimes(1);
  bridge.change('1', resolved);
  await waitFor(() =>
    expect(view.container.querySelector('.artifact-preview-card-name')?.textContent).toContain(
      'After update'
    )
  );
  view.unmount();
  expect(bridge.stopPreviewFileWatch).toHaveBeenCalledWith('1');
});

it.each([false, true])(
  'keeps the compact preview actions when the reader fails (%s)',
  async (throws) => {
    const readFile = vi.fn(async () => {
      if (throws) throw new Error('Unavailable');
      return { success: false };
    });
    vi.stubGlobal('electronAPI', { filesystem: { readFile } });
    const { container } = render(<ArtifactPreviewCard path="/workspace/report.md" language="en" />);
    await waitFor(() => expect(readFile).toHaveBeenCalled());
    expect(container.querySelector('[data-rich-artifact-viewport]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Preview report.md' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'More actions' })).toBeTruthy();
  }
);

it('opens a deliverable in the stage, preserves the composer and reloads through a turn', async () => {
  const path = '/workspace/dashboard.html';
  const files = { [path]: '<title>Topic bank</title><h1>7 days</h1>' };
  const bridge = previewBridge(files);
  const c = { ...controller('Here is the dashboard.', [path]), drawerTab: 'tasks' as const };
  const view = render(<BotConversationPane language="en" controller={c} />);
  const composer = screen.getByRole<HTMLTextAreaElement>('textbox');
  const drawer = screen.getByRole('complementary', { name: 'Activity' });
  await waitFor(() => expect(bridge.watchPreviewFile).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole('button', { name: /^Preview dashboard\.html$/ }));
  const canvas = () => view.container.querySelector<HTMLElement>('[data-bot-stage-canvas]')!;
  expect(canvas()).toBeTruthy();
  expect(canvas().closest('.bot-stage')?.getAttribute('data-stage-open')).toBe('true');
  expect(drawer.hidden).toBe(true);
  expect(screen.queryByRole('complementary', { name: 'Activity' })).toBeNull();
  const back = screen.getByRole('button', { name: 'Back to chat' });
  expect(canvas().querySelector('[data-bot-stage-header]')?.firstElementChild).toBe(back);
  expect(back.textContent).toBe('Back to chat');
  fireEvent.click(canvas().querySelector('[data-bot-stage-body]')!);
  expect(canvas()).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByRole('log')).toBeNull();
  expect(screen.getByRole('textbox')).toBe(composer);
  const frame = () => canvas().querySelector('iframe');
  await waitFor(() => expect(frame()?.srcdoc).toContain('7 days'));
  await waitFor(() => expect(composer.placeholder).toBe('Continue or refine "Topic bank"…'));
  expect(frame()?.srcdoc).toContain('<style data-ncc-preview-scrollbar>');
  await waitFor(() => expect(bridge.watchPreviewFile).toHaveBeenCalledTimes(2));

  fireEvent.change(composer, { target: { value: 'Change the half-life' } });
  fireEvent.keyDown(composer, { key: 'Enter' });
  await waitFor(() => expect(c.sendPrompt).toHaveBeenCalledWith('Change the half-life', []));
  view.rerender(<BotConversationPane language="en" controller={{ ...c, running: true }} />);
  const pill = () => view.container.querySelector('[data-bot-stage-reply-pill]');
  expect(pill()?.textContent).toContain('Updating');
  expect(pill()?.querySelector('[data-oria-mascot]')?.getAttribute('data-oria-mascot-state')).toBe(
    'writing'
  );

  files[path] = '<title>Topic bank</title><h1>9 days</h1>';
  const stageWatch = await bridge.watchPreviewFile.mock.results.at(-1)!.value;
  bridge.change(stageWatch.id, path);
  await waitFor(() => expect(frame()?.srcdoc).toContain('9 days'));
  files[path] = '<title>Topic bank</title><h1>10 days</h1>';
  const settled = {
    ...c,
    thread: {
      ...c.thread,
      messages: [
        ...c.thread.messages,
        { id: 'm2', role: 'assistant' as const, text: 'Changed to 10 days.' },
      ],
    },
  };
  view.rerender(<BotConversationPane language="en" controller={settled} />);
  await waitFor(() => expect(frame()?.srcdoc).toContain('10 days'));
  expect(pill()?.textContent).toContain('Changed to 10 days.');
  expect(pill()?.querySelector('[data-oria-mascot]')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'View full reply' }));
  expect(screen.getByRole('log').textContent).toContain('Changed to 10 days.');

  for (const close of [
    () => fireEvent.click(screen.getByRole('button', { name: 'Back to chat' })),
    () => fireEvent.click(canvas().closest('.bot-stage-backdrop')!),
    () => fireEvent.keyDown(document, { key: 'Escape' }),
    () => act(() => expect(interceptPreviewClose()).toBe(true)),
  ]) {
    fireEvent.click(screen.getByRole('button', { name: /^Preview dashboard\.html$/ }));
    expect(canvas()).toBeTruthy();
    close();
    expect(canvas()).toBeNull();
    expect(screen.getByRole('complementary', { name: 'Activity' })).toBe(drawer);
    expect(drawer.closest('.bot-stage')?.getAttribute('data-stage-open')).toBe('false');
    expect(screen.getByRole('log')).toBeTruthy();
  }
  expect(interceptPreviewClose()).toBe(false);
});

it('handles native Escape only when the active stage iframe owns focus', async () => {
  const path = '/workspace/dashboard.html';
  previewBridge({ [path]: '<h1>Dashboard</h1>' });
  let frameEscape: (() => void) | undefined;
  const unsubscribe = vi.fn();
  vi.stubGlobal('electronAPI', {
    ...window.electronAPI,
    onPreviewFrameEscape: (callback: () => void) => {
      frameEscape = callback;
      return unsubscribe;
    },
  });
  const c = controller(`::preview{file="${path}"}`);
  const { container } = render(<BotConversationPane language="en" controller={c} />);
  fireEvent.click(screen.getByRole('button', { name: 'dashboard.html' }));
  const canvas = () => container.querySelector('[data-bot-stage-canvas]');
  await waitFor(() => expect(canvas()?.querySelector('iframe')).toBeTruthy());
  act(() => frameEscape?.());
  expect(canvas()).toBeTruthy();
  canvas()!.querySelector('iframe')!.focus();
  act(() => frameEscape?.());
  expect(canvas()).toBeNull();
  expect(unsubscribe).toHaveBeenCalledOnce();
});

it('opens a TSV output from the drawer and keeps its folder action separate', async () => {
  const path = '/workspace/sales.tsv';
  const rows = [
    'Region\tTotal',
    'North\t19',
    ...Array.from({ length: 10 }, (_, index) => `South ${index}\t0`),
  ];
  previewBridge({ [path]: rows.join('\n') });
  const showItemInFolder = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal('electronAPI', { ...window.electronAPI, showItemInFolder });
  const c = { ...controller('See the exported table.', [path]), drawerTab: 'tasks' as const };
  const { container } = render(<BotConversationPane language="en" controller={c} />);
  const outputs = within(screen.getByRole('region', { name: 'Outputs' }));
  fireEvent.click(outputs.getByRole('button', { name: 'Show in folder: sales.tsv' }));
  expect(showItemInFolder).toHaveBeenCalledWith(path, c.activeSessionId);
  expect(container.querySelector('[data-bot-stage-canvas]')).toBeNull();
  fireEvent.click(outputs.getByRole('button', { name: 'sales.tsv' }));
  const canvas = within(screen.getByRole('region', { name: 'sales.tsv' }));
  expect((await canvas.findAllByRole('row')).length).toBe(12);
  fireEvent.change(canvas.getByRole('searchbox', { name: 'Filter rows…' }), {
    target: { value: 'north' },
  });
  expect(canvas.getAllByRole('row')).toHaveLength(2);
  expect(canvas.getByRole('cell', { name: '19' })).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'Outputs' })).toBeNull();
  fireEvent.click(canvas.getByRole('button', { name: 'Back to chat' }));
  expect(outputs.getByRole('button', { name: 'sales.tsv' })).toBeTruthy();
});

it('opens inline Markdown, preserves a pending clarification and protects a composing draft from Escape', async () => {
  const path = '/workspace/plan.md';
  previewBridge({
    [path]: '# Delivery plan\n\n| Team | Task |\n| --- | --- |\n| North | Publish |',
  });
  const c = controller(`::preview{file="${path}"}`);
  persistBotRuntimeInteractive(c.activeSessionId!, {
    ...emptyBotInteractiveRuntime(),
    pendingPrompt: {
      kind: 'clarify',
      sessionId: c.activeSessionId!,
      requestId: 'stage-clarification',
      payload: { question: 'Which environment?', choices: ['Staging', 'Production'] },
    },
  });
  const view = render(<BotConversationPane language="en" controller={c} />);
  const clarification = screen.getByRole('region', { name: 'Clarification needed' });
  fireEvent.click(screen.getByRole('button', { name: 'plan.md' }));
  const canvas = () => view.container.querySelector<HTMLElement>('[data-bot-stage-canvas]')!;
  expect(clarification.isConnected).toBe(true);
  expect(screen.queryByRole('region', { name: 'Clarification needed' })).toBeNull();
  expect(await within(canvas()).findByRole('cell', { name: 'Publish' })).toBeTruthy();
  fireEvent.click(within(canvas()).getByRole('button', { name: 'Source' }));
  expect(within(canvas()).getByText(/\| North \| Publish \|/)).toBeTruthy();
  fireEvent.click(within(canvas()).getByRole('button', { name: 'Rendered view' }));

  const composer = view.container.querySelector('textarea')!;
  act(() => composer.focus());
  fireEvent.compositionStart(composer);
  fireEvent.keyDown(composer, { key: 'Escape', isComposing: true });
  expect(canvas()).toBeTruthy();
  fireEvent.compositionEnd(composer);
  fireEvent.change(composer, { target: { value: 'Keep this draft' } });
  fireEvent.keyDown(composer, { key: 'Escape' });
  expect(canvas()).toBeNull();
  expect(composer.value).toBe('Keep this draft');
  expect(screen.getByRole('region', { name: 'Clarification needed' })).toBe(clarification);
  fireEvent.click(screen.getByRole('button', { name: 'plan.md' }));
  fireEvent.click(screen.getByRole('button', { name: /Needs your input/ }));
  expect(canvas()).toBeNull();
  expect(screen.getByRole('region', { name: 'Clarification needed' })).toBe(clarification);
  fireEvent.click(screen.getByRole('button', { name: 'plan.md' }));

  view.rerender(
    <BotConversationPane language="en" controller={{ ...c, activeSessionId: 'other-session' }} />
  );
  expect(canvas()).toBeNull();
  view.rerender(<BotConversationPane language="en" controller={c} />);
  expect(canvas()).toBeNull();
});

const proposal = {
  title: 'Review rollout',
  summary: 'Choose a deployment approach.',
  options: [
    { id: 'a', label: 'Direct', content: '# Direct rollout\n\n1. Publish to all users.' },
    { id: 'b', label: 'Canary', content: '# Canary rollout\n\n1. Verify staging.' },
  ],
};
const proposalFence = (value: object) => '```newcc-proposal\n' + JSON.stringify(value) + '\n```';

it('hides the decision only after ledger hydration displays its receipt and preserves archived reviews', async () => {
  const plan = { title: 'Release' };
  const prompt = buildProposalDecisionPrompt(plan, 'approved', {});
  let resolve!: (value: unknown) => void;
  const record = vi.fn(
    () =>
      new Promise((done) => {
        resolve = done;
      })
  );
  vi.stubGlobal('electronAPI', { proposalLedger: { record } });
  const c = controller(proposalFence(plan));
  c.thread.messages.push({ id: 'review', role: 'user', text: prompt });
  c.archivedContexts = [
    {
      id: 'old',
      messages: [
        { id: 'prior', role: 'assistant', text: proposalFence(plan) },
        { id: 'archived-review', role: 'user', text: prompt },
      ],
    },
  ];
  const { container } = render(<BotConversationPane language="zh" controller={c} />);
  expect(screen.getAllByText('✓ 已批准执行 · Release')).toHaveLength(2);
  expect(container.textContent).not.toContain('proposal_decision');
  await act(async () =>
    resolve({ ...plan, id: 'p', sessionId: 'stage-session', status: 'approved' })
  );
  expect(screen.getAllByText('✓ 已批准执行 · Release')).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Release' })).toBeTruthy();
});

it('uses one 52px draggable stage header with floating controls and review clearance', () => {
  const css = ['bot-shell.css', 'bot-stage-canvas.css']
    .map((file) => readFileSync('src/modules/bot-shell/components/' + file, 'utf8'))
    .join('\n');
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
  const c = controller(proposalFence(proposal));
  const { container } = render(
    <>
      <style>{css}</style>
      <BotConversationPane language="en" controller={c} sidebarCollapsed />
    </>
  );
  fireEvent.click(screen.getByRole('button', { name: 'Review proposal: Review rollout' }));
  const header = container.querySelector('.bot-stage-header')!;
  const form = container.querySelector('.bot-composer-area')!;
  expect(getComputedStyle(container.querySelector('.bot-header')!).display).toBe('none');
  expect(getComputedStyle(header).height).toBe('52px');
  expect(getComputedStyle(header).paddingInlineStart).toBe('80px');
  expect(getComputedStyle(form).position).toBe('absolute');
  expect(getComputedStyle(form).pointerEvents).toBe('none');
  expect(getComputedStyle(form.querySelector('textarea')!).pointerEvents).toBe('auto');
  expect(
    getComputedStyle(container.querySelector('.bot-chat-column')!).getPropertyValue(
      '--bot-stage-clearance'
    )
  ).toContain('136px');
  expect(
    getComputedStyle(container.querySelector('[data-proposal-review-footer]')!).marginBottom
  ).toBe('136px');
  const column = container.querySelector<HTMLElement>('.bot-chat-column')!;
  column.style.setProperty('--bot-stage-clearance', '152px');
  expect(
    getComputedStyle(container.querySelector('[data-proposal-review-footer]')!).marginBottom
  ).toBe('152px');
  expect(css).toMatch(/\.bot-stage-header button\s*\{\s*-webkit-app-region: no-drag/);
  expect(css).toMatch(/\.bot-stage-header\s*\{[^}]*-webkit-app-region: drag/);
});

it.each(['approved', 'rejected'] as const)(
  'uses the existing proposal ledger flow for a stage decision (%s)',
  async (decision) => {
    const ledgerItem = {
      ...proposal,
      id: 'stage-plan',
      sessionId: 'stage-session',
      status: 'pending',
    };
    const record = vi.fn(async () => ({ ...ledgerItem, selectedOptionId: 'b' }));
    const decide = vi.fn(async () => ({ ...ledgerItem, status: decision }));
    vi.stubGlobal('electronAPI', { proposalLedger: { record, decide } });
    const c = controller(proposalFence(proposal));
    const { container } = render(<BotConversationPane language="zh" controller={c} />);
    expect(container.querySelector('[data-proposal-snippet]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '审阅方案：Review rollout' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    const canvas = within(screen.getByRole('region', { name: proposal.title }));
    // The ledger can finish hydrating after the stage has already opened.
    await waitFor(() =>
      expect(
        canvas.getByRole<HTMLButtonElement>('button', { name: '批准执行（Canary）' }).disabled
      ).toBe(false)
    );
    const header = container.querySelector('[data-bot-stage-header]')!;
    const body = container.querySelector('[data-bot-stage-body]')!;
    expect(within(header as HTMLElement).queryByRole('button', { name: /批准执行/ })).toBeNull();
    const footer = container.querySelector<HTMLElement>('[data-proposal-review-footer]')!;
    expect(body.nextElementSibling).toBe(footer);
    expect(footer.className).toContain('shrink-0');
    expect(canvas.getByRole<HTMLInputElement>('radio', { name: 'Canary' }).checked).toBe(true);
    fireEvent.click(canvas.getByRole('radio', { name: 'Direct · 推荐' }));
    expect(within(footer).getByRole('button', { name: '批准执行（Direct）' })).toBeTruthy();
    expect(canvas.getByRole('heading', { name: 'Direct rollout' })).toBeTruthy();
    expect(canvas.getByRole('heading', { name: 'Canary rollout' })).toBeTruthy();

    const comments = decision === 'rejected' ? 'Include a rollback step' : '';
    if (decision === 'rejected') {
      const trigger = canvas.getByRole('button', { name: '添加批注：Verify staging.' });
      fireEvent.click(trigger);
      fireEvent.keyDown(canvas.getByRole('textbox', { name: '批注' }), { key: 'Escape' });
      expect(canvas.queryByRole('textbox', { name: '批注' })).toBeNull();
      fireEvent.click(trigger);
      const field = canvas.getByRole('textbox', { name: '批注' });
      fireEvent.change(field, { target: { value: comments } });
      fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true });
      expect(canvas.getByText(comments).closest('[data-anchored-comment]')).toBeTruthy();
      expect(within(footer).queryByRole('button', { name: /批准执行/ })).toBeNull();
      fireEvent.click(within(footer).getByRole('button', { name: '提交修改意见 (1)' }));
    } else {
      fireEvent.click(within(footer).getByRole('button', { name: '批准执行（Direct）' }));
    }
    await waitFor(() =>
      expect(decide).toHaveBeenCalledWith('stage-plan', decision, {
        selectedOptionId: 'a',
        comments: comments ? expect.stringContaining('> Verify staging.\n\n' + comments) : '',
      })
    );
    expect(c.sendPrompt).toHaveBeenCalledTimes(1);
    expect(c.sendPrompt).toHaveBeenCalledWith(expect.stringContaining(`"decision": "${decision}"`));
    const receipt = decision === 'approved' ? '已批准执行' : '已退回修改';
    expect((await canvas.findByRole('status')).textContent).toContain(receipt);
    fireEvent.click(canvas.getByRole('button', { name: '返回对话' }));
    expect(within(screen.getByRole('log')).getByText(receipt)).toBeTruthy();
  }
);

it('routes Workbench inline files and proposals directly to the workspace callbacks', async () => {
  const path = '/workspace/report.md';
  previewBridge({ [path]: '# Weekly results\n\nPublished.' });
  const reveal = vi.fn();
  const openFile = vi.fn();
  const openProposal = vi.fn();
  await loadMessageList();
  const { container } = await act(async () =>
    render(
      <Suspense fallback={null}>
        <OriaCoreConversationMessageList
          sessionId="workbench"
          language="en"
          workspaceAvailable
          workspaceRoot="/workspace"
          messages={[
            {
              id: 'workbench-message',
              role: 'assistant',
              content: `::preview{file="${path}"}\n\n${proposalFence(proposal)}`,
              timestamp: new Date(1),
            },
          ]}
          isResponding={false}
          isStreaming={false}
          streamingText=""
          onSubmitProposalDecision={vi.fn()}
          onOpenPreview={openFile}
          onNavigateWorkspace={vi.fn()}
          onOpenProposalPreview={openProposal}
          onRevealWorkspace={reveal}
          onReportError={vi.fn()}
        />
      </Suspense>
    )
  );
  await waitFor(() => expect(container.querySelector('[data-deliverable-pill]')).toBeTruthy());
  fireEvent.click(container.querySelector<HTMLElement>('[data-deliverable-pill]')!);
  expect(openFile).toHaveBeenCalledWith(path);
  expect(reveal).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Review proposal: Review rollout' }));
  expect(openProposal).toHaveBeenCalledWith(
    proposal,
    'a',
    expect.objectContaining({ submitDecision: expect.any(Function) })
  );
  expect(reveal).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it.each(['turn output', 'file-backed proposal', 'inline proposal', 'inline approval'])(
  'renders a Workbench %s in the split-pane and watches disk-backed documents',
  async (entry) => {
    const inline = entry === 'inline proposal' || entry === 'inline approval';
    const path = '/workspace/results.html';
    const files = { [path]: '<main>Published results</main>' };
    const bridge = previewBridge(files);
    const sessionId = 'workbench-stage';
    const reveal = vi.fn();
    const submit = vi.fn();
    function Workbench() {
      const desktop = useOriaCoreDesktopSurface({
        activeSessionId: sessionId,
        ownedSessionIds: [sessionId],
        workspaceKindBySessionId: { [sessionId]: 'project' },
        activeCwd: '/workspace',
        onMessageReaction: vi.fn(),
        onRevealSidebar: vi.fn(),
        onRevealChat: vi.fn(),
        onRevealWorkspace: reveal,
      });
      const open = (path: string) => void desktop.openPreview(path);
      return (
        <Suspense fallback={null}>
          {entry === 'turn output' ? (
            <OutputArtifacts
              language="en"
              taskSessionId={sessionId}
              onOpenInSidePanel={open}
              outcome={{
                id: 'outcome',
                sessionId,
                runId: 'run',
                status: 'complete',
                startedAt: new Date(1),
                updatedAt: new Date(1),
                outputs: [{ id: 'result', kind: 'file', value: path, title: 'results.html' }],
              }}
            />
          ) : (
            <OriaCoreConversationMessageList
              sessionId={sessionId}
              language="en"
              workspaceAvailable
              workspaceRoot="/workspace"
              messages={[
                {
                  id: 'doc',
                  role: 'assistant',
                  content: proposalFence(
                    inline
                      ? {
                          ...proposal,
                          title: 'Inline plan',
                          options: [
                            proposal.options[0],
                            { ...proposal.options[1], summary: 'Recommended for rollout' },
                          ],
                        }
                      : {
                          title: 'Results plan',
                          content: 'See attached results.',
                          artifactPath: path,
                        }
                  ),
                  timestamp: new Date(1),
                },
              ]}
              isResponding={false}
              isStreaming={false}
              streamingText=""
              onOpenProposalPreview={desktop.openProposalPreview}
              onSubmitProposalDecision={submit}
              onOpenPreview={desktop.openPreview}
              onNavigateWorkspace={vi.fn()}
              onReportError={vi.fn()}
            />
          )}
          <OriaCoreDesktopWorkspace
            sessionId={sessionId}
            language="en"
            cwd="/workspace"
            state={desktop.state}
            activeTabId={desktop.activeTabId}
            tabs={desktop.tabs}
            width={480}
            minWidth={300}
            maxWidth={900}
            closeThreshold={220}
            isFullWidth={false}
            workspaceAvailable
            onWidthChange={vi.fn()}
            onRequestClose={vi.fn()}
            onActivateTab={desktop.activateTab}
            onCloseTab={desktop.closeTab}
            onSelectTerminal={desktop.selectTerminal}
            onCloseTerminal={desktop.closeTerminal}
            onOpenPreview={desktop.openPreview}
            onReloadPreview={desktop.reloadPreview}
          />
        </Suspense>
      );
    }
    const { container } = render(<Workbench />);
    if (entry === 'turn output') {
      await waitFor(() => expect(container.querySelector('[data-deliverable-pill]')).toBeTruthy());
    }
    const previewButton =
      entry === 'turn output'
        ? container.querySelector<HTMLElement>('[data-deliverable-pill]')!
        : within(
            await screen.findByRole('region', {
              name: inline ? 'Inline plan' : 'Results plan',
            })
          ).getByRole('button', { name: /^Review proposal:/ });
    fireEvent.click(previewButton);
    expect(screen.queryByRole('dialog')).toBeNull();
    if (inline) {
      expect(await screen.findByRole('heading', { name: 'Direct rollout' })).toBeTruthy();
      expect(screen.getByRole('heading', { name: 'Canary rollout' })).toBeTruthy();
      expect(bridge.watchPreviewFile).not.toHaveBeenCalled();
      const preview = container.querySelector('[data-oria-core-file-preview]')!;
      const footer = preview.querySelector<HTMLElement>('[data-proposal-review-footer]')!;
      expect(footer.parentElement).toBe(preview);
      expect(
        footer.previousElementSibling?.contains(
          screen.getByRole('heading', { name: 'Canary rollout' })
        )
      ).toBe(true);
      expect(preview.lastElementChild).toBe(footer);
      expect(
        screen.getByRole<HTMLInputElement>('radio', { name: 'Canary · Recommended' }).checked
      ).toBe(true);
      expect(within(footer).getByRole('button', { name: 'Proceed (Canary)' })).toBeTruthy();
      fireEvent.click(screen.getByRole('radio', { name: 'Direct' }));
      if (entry === 'inline approval') {
        fireEvent.click(within(footer).getByRole('button', { name: 'Proceed (Direct)' }));
        await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
        expect(JSON.parse(submit.mock.calls[0][0].split('\n\n')[1])).toMatchObject({
          decision: 'approved',
          selectedOptionId: 'a',
        });
        return;
      }
      fireEvent.click(screen.getByRole('button', { name: 'Add comment: Canary rollout' }));
      fireEvent.change(screen.getByRole('textbox', { name: 'Comment' }), {
        target: { value: 'Include the rollback trigger.' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save comment' }));
      fireEvent.click(within(footer).getByRole('button', { name: 'Submit Review (1)' }));
      await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
      const payload = JSON.parse(submit.mock.calls[0][0].split('\n\n')[1]);
      expect(payload.decision).toBe('rejected');
      expect(payload.comments).toContain('> Canary rollout\n\nInclude the rollback trigger.');
      expect(screen.queryByRole('button', { name: 'Submit Review (1)' })).toBeNull();
      return;
    }
    const preview = () =>
      container.querySelector<HTMLIFrameElement>('[data-oria-core-local-html-preview] iframe');
    await waitFor(() => expect(preview()?.srcdoc).toContain('Published results'));
    expect(reveal).toHaveBeenCalledWith('preview');
    const workspaceWatch = await bridge.watchPreviewFile.mock.results.at(-1)!.value;
    files[path] = '<main>Refreshed results</main>';
    bridge.change(workspaceWatch.id, path);
    await waitFor(() => expect(preview()?.srcdoc).toContain('Refreshed results'));
    if (entry === 'file-backed proposal') {
      const pane = preview()!.closest<HTMLElement>('[data-oria-core-local-html-preview]')!;
      fireEvent.click(within(pane).getByRole('button', { name: 'Proceed' }));
      await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
      expect(submit.mock.calls[0][0]).toContain('"decision": "approved"');
    }
  }
);

it('reads a projectless archived output using the archived session and keeps a refused read scoped', async () => {
  const path = 'notes.md';
  const c = controller('Current conversation');
  c.archivedContexts = [
    {
      id: 'stored-old',
      sessionId: 'public-old',
      messages: [{ id: 'old-message', role: 'assistant', text: '::preview{file="notes.md"}' }],
    },
  ];
  const files = { [path]: '# Archived content' };
  const bridge = previewBridge(files);
  const readFile = vi.fn(async () => 'Current workspace content');
  const readFileDataUrl = vi.fn(async () => ({ ok: false }));
  vi.stubGlobal('electronAPI', {
    ...window.electronAPI,
    filesystem: { readFile, readFileDataUrl },
  });
  render(<BotConversationPane language="en" controller={c} />);
  fireEvent.click(screen.getByRole('button', { name: 'notes.md' }));
  expect(await screen.findByRole('heading', { name: 'Archived content' })).toBeTruthy();
  expect(bridge.resolvePreviewTarget).toHaveBeenCalledWith({
    target: path,
    sessionId: 'public-old',
  });
  fireEvent.click(screen.getByRole('button', { name: 'Back to chat' }));
  delete (files as Record<string, string>)[path];
  fireEvent.click(screen.getByRole('button', { name: 'notes.md' }));
  expect(await screen.findByText('Unable to preview this file.')).toBeTruthy();
  expect(readFileDataUrl).toHaveBeenCalledWith(path, 'public-old');
  expect(readFile).not.toHaveBeenCalled();
});

it('opens a delivered archive in the default app from the drawer with a separate reveal action', async () => {
  const path = '/workspace/delivery.zip';
  const c = { ...controller('Archive ready.', [path]), drawerTab: 'tasks' as const };
  const openFilePath = vi.fn(async () => ({ ok: true }));
  const showItemInFolder = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal('electronAPI', { openFilePath, showItemInFolder });
  render(<BotConversationPane language="en" controller={c} />);
  const drawer = within(screen.getByRole('region', { name: 'Outputs' }));
  fireEvent.click(drawer.getByRole('button', { name: 'delivery.zip' }));
  expect(openFilePath).toHaveBeenCalledWith(path, 'stage-session');
  expect(showItemInFolder).not.toHaveBeenCalled();
  fireEvent.click(drawer.getByRole('button', { name: 'Show in folder: delivery.zip' }));
  expect(showItemInFolder).toHaveBeenCalledWith(path, 'stage-session');
});

function persistDocument(sessionId: string, path: string, pinned = false) {
  const id = 'file:' + path;
  writeOriaCoreWorkspaceTopology(sessionId, {
    right: {
      tabIds: [id],
      activeTabId: id,
      ...(pinned
        ? { tabs: [{ id, kind: 'preview', title: 'My pinned report', pinned, closable: true }] }
        : {}),
    },
  });
}

function RestoredWorkbench({
  sessionId,
  pending = false,
}: {
  sessionId: string;
  pending?: boolean;
}) {
  const desktop = useOriaCoreDesktopSurface({
    activeSessionId: sessionId,
    activeProfile: sessionId === 'first' ? 'writer' : null,
    ownedSessionIds: ['first', 'second'],
    sessionOwnershipPending: pending,
    workspaceKindBySessionId: { first: 'projectless', second: 'projectless' },
    activeCwd: null,
    onMessageReaction: vi.fn(),
    onRevealChat: vi.fn(),
    onRevealWorkspace: vi.fn(),
    onRevealSidebar: vi.fn(),
  });
  return (
    <OriaCoreDesktopWorkspace
      sessionId={sessionId}
      sessionOwnershipPending={pending}
      language="en"
      cwd={null}
      state={desktop.state}
      tabs={desktop.tabs}
      activeTabId={desktop.activeTabId}
      width={480}
      minWidth={300}
      maxWidth={900}
      closeThreshold={220}
      isFullWidth={false}
      workspaceAvailable
      onWidthChange={vi.fn()}
      onRequestClose={vi.fn()}
      onActivateTab={desktop.activateTab}
      onCloseTab={desktop.closeTab}
      onSelectTerminal={desktop.selectTerminal}
      onCloseTerminal={desktop.closeTerminal}
      onOpenPreview={desktop.openPreview}
      onReloadPreview={desktop.reloadPreview}
    />
  );
}

it('restores a pinned document after ownership is ready and retries a missing file under that session', async () => {
  const path = '/scratch/published.html';
  persistDocument('first', path, true);
  const files: Record<string, string> = {};
  const bridge = previewBridge(files);
  const view = render(<RestoredWorkbench sessionId="first" pending />);
  expect(bridge.resolvePreviewTarget).not.toHaveBeenCalled();
  expect(view.container.querySelector('[data-oria-core-browser-tab]')).toBeNull();
  view.rerender(<RestoredWorkbench sessionId="first" />);
  expect((await screen.findByRole('alert')).textContent).toContain('This document is unavailable');
  files[path] = '<h1>Freshly published</h1>';
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() =>
    expect(view.container.querySelector('iframe')?.srcdoc).toContain('Freshly published')
  );
  expect(bridge.resolvePreviewTarget.mock.calls.map(([input]) => input)).toEqual([
    { sessionId: 'first', target: path },
    { sessionId: 'first', target: path },
  ]);
  const topology = readOriaCoreWorkspaceTopologies().first;
  expect(topology.right.tabs).toEqual([
    expect.objectContaining({ id: 'file:' + path, pinned: true, title: 'My pinned report' }),
  ]);
  expect(JSON.stringify(topology)).not.toContain('Freshly published');
});

it('discards a late restored document after switching sessions or closing its tab', async () => {
  const path = '/scratch/shared.html';
  persistDocument('first', path);
  persistDocument('second', path, true);
  const bridge = previewBridge({ [path]: '<main>Second session document</main>' });
  let finish!: (value: null) => void;
  const delayed = new Promise<null>((resolve) => {
    finish = resolve;
  });
  bridge.resolvePreviewTarget.mockImplementationOnce(() => delayed);
  const view = render(<RestoredWorkbench sessionId="first" />);
  await waitFor(() =>
    expect(bridge.resolvePreviewTarget).toHaveBeenCalledWith({ sessionId: 'first', target: path })
  );
  view.rerender(<RestoredWorkbench sessionId="second" />);
  await waitFor(() =>
    expect(view.container.querySelector('iframe')?.srcdoc).toContain('Second session document')
  );
  await act(async () => finish(null));
  expect(screen.queryByRole('alert')).toBeNull();
  let readClosed!: (value: null) => void;
  bridge.resolvePreviewTarget.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        readClosed = resolve;
      })
  );
  view.rerender(<RestoredWorkbench sessionId="first" />);
  await waitFor(() => expect(bridge.resolvePreviewTarget).toHaveBeenCalledTimes(3));
  fireEvent.click(screen.getByRole('button', { name: /^Close / }));
  await act(async () => readClosed(null));
  expect(readOriaCoreWorkspaceTopologies().first.right.tabIds).toEqual([]);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('restores a saved inline proposal from its session ledger in read-only form', async () => {
  const path = 'proposal:Release:main.md';
  persistDocument('first', path, true);
  const bridge = previewBridge({});
  const list = vi.fn(async () => [
    { sessionId: 'second', id: 'unrelated', title: 'Release', content: '# Wrong session' },
    { sessionId: 'first', id: 'p', title: 'Release', content: '# Authorized plan' },
  ]);
  vi.stubGlobal('electronAPI', { ...window.electronAPI, proposalLedger: { list } });
  render(<RestoredWorkbench sessionId="first" />);
  expect(await screen.findByRole('heading', { name: 'Authorized plan' })).toBeTruthy();
  expect(list).toHaveBeenCalledWith({ sessionId: 'first' });
  expect(bridge.resolvePreviewTarget).not.toHaveBeenCalled();
  expect(screen.queryByText('Wrong session')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Proceed' })).toBeNull();
});

it('keeps a pending watch refresh from reopening a closed document', async () => {
  const path = '/scratch/note.html';
  persistDocument('first', path);
  const bridge = previewBridge({ [path]: '<h1>My note</h1>' });
  const view = render(<RestoredWorkbench sessionId="first" />);
  await waitFor(() => expect(view.container.querySelector('iframe')?.srcdoc).toContain('My note'));
  const watch = await bridge.watchPreviewFile.mock.results[0].value;
  const activeResult = await bridge.resolvePreviewTarget.mock.results[0].value;
  let finish!: (value: typeof activeResult) => void;
  bridge.resolvePreviewTarget.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  bridge.change(watch.id, path);
  await waitFor(() => expect(bridge.resolvePreviewTarget).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByRole('button', { name: /^Close / }));
  await act(async () => finish(activeResult));
  expect(readOriaCoreWorkspaceTopologies().first.right.tabIds).toEqual([]);
  expect(view.container.querySelector('iframe')).toBeNull();
});

it.each([false, true])(
  'restores a skill document through its profile reader (legacy metadata: %s)',
  async (legacy) => {
    const path = '/profile/writer/skills/publish/SKILL.md';
    const id = 'file:' + path;
    writeOriaCoreWorkspaceTopology('first', {
      right: {
        tabIds: [id],
        activeTabId: id,
        tabs: [
          {
            id,
            kind: 'preview',
            closable: true,
            pinned: true,
            title: legacy ? 'publish/SKILL.md' : 'Pinned workflow',
            props: legacy ? { path } : { path, skillName: 'publish' },
          },
        ],
      },
    });
    const bridge = previewBridge({});
    const getHubSkillDetail = vi.fn(async () => ({
      name: 'publish',
      path,
      content: '# Release checklist',
    }));
    vi.stubGlobal('electronAPI', {
      ...window.electronAPI,
      oriaCore: { ...window.electronAPI.oriaCore, getHubSkillDetail },
    });
    render(<RestoredWorkbench sessionId="first" />);
    expect(await screen.findByRole('heading', { name: 'Release checklist' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(getHubSkillDetail).toHaveBeenCalledWith({ profile: 'writer', name: 'publish' });
    expect(bridge.resolvePreviewTarget).not.toHaveBeenCalled();
  }
);

it('reopens recorded artifacts after history loads and keeps another conversation out of a restored tab', async () => {
  const detection = { kind: 'code' as const, language: 'typescript', title: 'Approved output' };
  const registry = useArtifactRegistry.getState();
  const { artifactId } = registry.upsert('first', detection, 'recordedBody();')!;
  registry.clear();
  const id = 'artifact:' + artifactId;
  for (const sessionId of ['first', 'second']) {
    writeOriaCoreWorkspaceTopology(sessionId, { right: { tabIds: [id], activeTabId: id } });
  }
  previewBridge({});
  const view = render(<RestoredWorkbench sessionId="first" />);
  act(() => {
    registry.upsert('first', detection, 'recordedBody();');
  });
  expect(await screen.findByText('recordedBody();')).toBeTruthy();
  view.rerender(<RestoredWorkbench sessionId="second" />);
  expect(screen.queryByText('recordedBody();')).toBeNull();
  expect(screen.getByRole('alert').textContent).toContain('unavailable in this conversation');
});
