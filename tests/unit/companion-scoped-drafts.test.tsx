import '@testing-library/jest-dom/vitest';
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { CompanionMissionSnapshot } from '../../electron/shared/companion';
import { CompanionMicroPanel } from '../../src/companion/CompanionMicroPanel';
import { CompanionOrbStage } from '../../src/companion/CompanionOrbStage';

const base: CompanionMissionSnapshot = {
  activeTargetId: 'chief',
  activeTargetSessionId: 'private',
  chiefBotAppearance: { name: 'Oria', silhouette: 'luma', accentColor: '#abc' },
  targets: [
    { id: 'chief', ref: { kind: 'chief' }, name: 'Oria' },
    { id: 'group:g', ref: { kind: 'group', roomId: 'g' }, name: '产品群' },
    { id: 'bot:b', ref: { kind: 'bot', profileId: 'b' }, name: '研究员' },
  ],
  items: [],
  runningCount: 0,
  deliveredCount: 0,
  pendingApprovalCount: 0,
};
const group = { ...base, activeTargetId: 'group:g', activeTargetSessionId: 'g' };
const screenshot = {
  ok: true,
  title: 'Private window',
  sourceId: 'window:42:0',
  dataUrl: 'data:image/png;base64,YQ==',
};
const props = { onRestore: vi.fn() };
const panel = (snapshot: CompanionMissionSnapshot) => (
  <CompanionMicroPanel {...props} snapshot={snapshot} />
);
const input = () => screen.getByRole('textbox');
const button = (name: string) => screen.getByRole('button', { name });
const enter = (value: string) => fireEvent.change(input(), { target: { value } });
const send = () => fireEvent.submit(input().closest('form')!);
const file = () =>
  Object.assign(new File(['SECRETDATA'], 'notes.txt', { type: 'text/plain' }), {
    path: '/secret/notes.txt',
  });
const attachText = async () => {
  fireEvent.drop(input(), { dataTransfer: { files: [file()] } });
  await screen.findByText('SECRETDATA');
};
function setup(extra: Record<string, unknown> = {}, snapshot = base) {
  const sendQuickMessageWithContext = vi.fn().mockResolvedValue(undefined);
  const api = { surface: 'companion', sendQuickMessageWithContext, ...extra };
  vi.stubGlobal('electronAPI', { companion: api });
  const view = render(panel(snapshot));
  return {
    submit: sendQuickMessageWithContext,
    show: (value: CompanionMissionSnapshot) => view.rerender(panel(value)),
  };
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it('removes both the file reference and extracted content in one operation', async () => {
  const { submit } = setup();
  await attachText();
  expect(screen.getByText(/\/secret\/notes.txt/)).toBeInTheDocument();
  expect(screen.getAllByRole('button', { name: '移除附件' })).toHaveLength(1);
  fireEvent.click(button('移除附件'));
  expect(screen.queryByText('SECRETDATA')).toBeNull();
  enter('plain text');
  send();
  expect(submit).toHaveBeenCalledExactlyOnceWith({
    message: 'plain text',
    draftScope: '["chief","private"]',
    target: { kind: 'chief' },
  });
});

it('isolates external target and session changes and never applies private material to group sends', async () => {
  const { submit, show } = setup();
  enter('private question');
  await attachText();
  show({ ...base, activeTargetSessionId: 'second' });
  expect(input()).toHaveValue('');
  enter('second question');
  show({ ...base, activeTargetId: 'bot:b' });
  expect(input()).toHaveValue('');
  expect(screen.queryByText('SECRETDATA')).toBeNull();
  show(group);
  fireEvent.paste(input(), { clipboardData: { files: [file()] } });
  fireEvent.drop(input(), { dataTransfer: { files: [file()] } });
  enter('hello group');
  send();
  expect(submit).toHaveBeenCalledExactlyOnceWith({
    message: 'hello group',
    target: { kind: 'group', roomId: 'g' },
    draftScope: '["group:g","g"]',
  });
  show({ ...base, activeTargetSessionId: 'second' });
  expect(input()).toHaveValue('second question');
  show(base);
  expect(input()).toHaveValue('private question');
  expect(screen.getByText('SECRETDATA')).toBeInTheDocument();
  send();
  expect(submit.mock.calls[1][0].message).toContain('SECRETDATA');
  expect(submit.mock.calls[1][0].message).toContain('[User attached file: /secret/notes.txt]');
  await act(async () => {
    await Promise.all(submit.mock.results.map(({ value }) => value));
  });
  expect(input()).toHaveValue('');
});

it('keeps the full original draft when the switch is rejected and blocks interim submissions', async () => {
  const switching = Promise.withResolvers<boolean>();
  const { submit } = setup({ selectTarget: () => switching.promise });
  await attachText();
  enter('private question');
  fireEvent.click(button('切换对话对象 · Oria'));
  fireEvent.click(screen.getByRole('option', { name: /产品群/ }));
  send();
  expect(submit).not.toHaveBeenCalled();
  await act(async () => switching.resolve(false));
  expect(input()).toHaveValue('private question');
  expect(screen.getByText('SECRETDATA')).toBeInTheDocument();
  expect(screen.getByText('切换失败，已恢复原对话对象')).toBeInTheDocument();
});

it('discards delayed captures, including after switching away and back to the same session', async () => {
  const pending = Promise.withResolvers<typeof screenshot>();
  const { show, submit } = setup({ screenLookup: () => pending.promise });
  fireEvent.click(button('附带当前屏幕'));
  show(group);
  show(base);
  await act(async () => pending.resolve(screenshot));
  expect(screen.queryByAltText('Private window')).toBeNull();
  enter('hello');
  send();
  expect(submit.mock.calls[0][0]).not.toHaveProperty('imageDataUrl');
});

it('rejects stale asynchronous file or paste results after external target changes', async () => {
  const { show } = setup();
  fireEvent.drop(input(), { dataTransfer: { files: [file()] } });
  show(group);
  show(base);
  fireEvent.paste(input(), { clipboardData: { files: [file()] } });
  show({ ...base, activeTargetId: 'bot:b' });
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  });
  expect(screen.queryByText('SECRETDATA')).toBeNull();
  show(base);
  expect(screen.queryByText('SECRETDATA')).toBeNull();
});

it('allows inspection, dismissal and source replacement, preserving the old screenshot until confirmed', async () => {
  const source = { id: 'screen:2:0', title: '整屏 · 显示器 2', displayId: '2' };
  const display = {
    ...screenshot,
    title: source.title,
    sourceId: source.id,
    dataUrl: 'data:image/png;base64,Yg==',
  };
  const screenLookup = vi
    .fn()
    .mockResolvedValueOnce(screenshot)
    .mockResolvedValueOnce({ ok: false, sources: [source] })
    .mockResolvedValueOnce({ ok: false, sources: [source] })
    .mockResolvedValueOnce(display);
  const { submit, show } = setup({ screenLookup });
  fireEvent.click(button('附带当前屏幕'));
  await screen.findByAltText(screenshot.title);
  show(group);
  expect(screen.queryByAltText(screenshot.title)).toBeNull();
  show(base);
  fireEvent.click(button('放大查看截图'));
  const zoom = screen.getByRole('dialog');
  fireEvent.click(within(zoom).getByRole('button', { name: '原始大小' }));
  expect(within(zoom).getByRole('button', { name: '适应窗口' })).toBeInTheDocument();
  expect(fireEvent.keyDown(document, { key: 'Escape' })).toBe(false);
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(button('重选截图来源'));
  await screen.findByRole('dialog');
  expect(fireEvent.keyDown(document, { key: 'Escape' })).toBe(false);
  expect(screen.getByAltText(screenshot.title)).toBeInTheDocument();
  fireEvent.click(button('重选截图来源'));
  fireEvent.click(await screen.findByRole('button', { name: source.title }));
  await screen.findByAltText(source.title);
  expect(screenLookup).toHaveBeenLastCalledWith({ source, english: false });
  send();
  expect(submit.mock.calls[0][0]).toMatchObject({
    imageDataUrl: display.dataUrl,
    imageTitle: source.title,
  });
});

it('restores a late failed send to its own session while leaving the active draft intact', async () => {
  const failure = Promise.withResolvers<void>();
  const { submit, show } = setup();
  submit.mockImplementationOnce(() => failure.promise);
  enter('private');
  await attachText();
  send();
  show(group);
  enter('group question');
  await act(async () => failure.reject(new Error('failed')));
  expect(input()).toHaveValue('group question');
  expect(screen.queryByText('SECRETDATA')).toBeNull();
  show(base);
  expect(input()).toHaveValue('private');
  expect(screen.getByText('SECRETDATA')).toBeInTheDocument();
});

it('ignores unscoped storage, mismatched handoffs, and group orb drops', async () => {
  localStorage.setItem('oria.companion.pendingPeek', JSON.stringify({ title: 'old' }));
  localStorage.setItem('oria:companion:pending-drop', JSON.stringify({ file: { title: 'stale' } }));
  const stageDrop = vi.fn();
  const takeDrop = vi
    .fn()
    .mockResolvedValue({ scope: '["chief","other"]', file: { title: 'wrong' } });
  const { show } = setup({ stageDrop, takeDrop });
  await waitFor(() => expect(takeDrop).toHaveBeenCalledWith('["chief","private"]'));
  expect(localStorage.getItem('oria.companion.pendingPeek')).toBeNull();
  expect(localStorage.getItem('oria:companion:pending-drop')).toBeNull();
  expect(screen.queryByTestId('companion-file-chip')).toBeNull();
  show(group);
  render(
    <CompanionOrbStage
      snapshot={group}
      expanded={false}
      onToggle={vi.fn()}
      onRestore={vi.fn()}
      onMove={vi.fn()}
      onSnap={vi.fn()}
      onMenu={vi.fn()}
    />
  );
  fireEvent.drop(button('产品群'), { dataTransfer: { files: [file()] } });
  expect(stageDrop).not.toHaveBeenCalled();
  expect(takeDrop).toHaveBeenCalledTimes(1);
});

it('distinguishes full local CSV statistics from the outgoing excerpt', async () => {
  const { submit } = setup();
  const table = 'a,b\n' + 'a,b\n'.repeat(1100) + 'LAST,ROW';
  fireEvent.drop(input(), { dataTransfer: { files: [new File([table], 'data.csv')] } });
  expect(await screen.findByText(/本地统计全表 · 1101 行/)).toBeInTheDocument();
  expect(screen.getByText(/本次发送节选 · 前 4,000 字符/)).toBeInTheDocument();
  fireEvent.click(button('核查异常与统计'));
  expect(submit.mock.calls[0][0].message).not.toContain('LAST,ROW');
});

it('restores an acknowledged draft on a later turn error without overwriting newer input', async () => {
  let fail!: (event: { error: string }) => void;
  const sendQuickMessageWithContext = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('electronAPI', {
    companion: { sendQuickMessageWithContext },
    agent: {
      onError: (listener: typeof fail) => {
        fail = listener;
        return () => {};
      },
    },
  });
  render(panel(base));
  enter('saved');
  await attachText();
  await act(async () => {
    send();
  });
  expect(input()).toHaveValue('');
  act(() => fail({ error: 'turn failed' }));
  expect(input()).toHaveValue('saved');
  expect(screen.getByText('SECRETDATA')).toBeInTheDocument();
  await act(async () => {
    send();
  });
  enter('new draft');
  act(() => fail({ error: 'turn failed' }));
  expect(input()).toHaveValue('new draft');
  expect(screen.queryByText('SECRETDATA')).toBeNull();
});

it('waits for the initial recipient before consuming a cold-start screenshot shortcut', async () => {
  const screenLookup = vi.fn().mockResolvedValue(screenshot);
  const onTriggerScreenLookup = vi.fn((listener: () => void) => {
    listener();
    return () => {};
  });
  vi.stubGlobal('electronAPI', {
    companion: { surface: 'companion', screenLookup, onTriggerScreenLookup },
  });
  const view = render(<CompanionMicroPanel {...props} snapshot={null} screenReady={false} />);
  expect(onTriggerScreenLookup).not.toHaveBeenCalled();
  view.rerender(<CompanionMicroPanel {...props} snapshot={group} screenReady />);
  expect(onTriggerScreenLookup).toHaveBeenCalledTimes(1);
  expect(screenLookup).not.toHaveBeenCalled();
});

it('receives a single-use orb handoff exactly once across the StrictMode mount probe', async () => {
  const takeDrop = vi
    .fn()
    .mockResolvedValueOnce({ scope: '["chief","private"]', file: { title: 'once.zip' } })
    .mockResolvedValue(null);
  vi.stubGlobal('electronAPI', { companion: { surface: 'companion', takeDrop } });
  render(<StrictMode>{panel(base)}</StrictMode>);
  expect(await screen.findByText('once.zip')).toBeInTheDocument();
  expect(takeDrop).toHaveBeenCalledTimes(1);
});

it('ignores a previous session’s finish and error events while the next recipient is waiting', async () => {
  let finish!: (event: { sessionId: string; content: string }) => void;
  let fail!: (event: { sessionId: string; error: string }) => void;
  vi.stubGlobal('electronAPI', {
    companion: { sendQuickMessageWithContext: vi.fn().mockResolvedValue(undefined) },
    agent: {
      onFinish: (listener: typeof finish) => {
        finish = listener;
        return () => {};
      },
      onError: (listener: typeof fail) => {
        fail = listener;
        return () => {};
      },
    },
  });
  const view = render(panel(base));
  enter('first');
  await act(async () => {
    send();
  });
  view.rerender(panel(group));
  enter('second');
  await act(async () => {
    send();
  });
  act(() => {
    finish({ sessionId: 'private', content: 'secret response' });
    fail({ sessionId: 'private', error: 'secret failure' });
  });
  expect(screen.queryByText(/secret/)).toBeNull();
  expect(button('停止生成')).toBeInTheDocument();
  expect(input()).toHaveValue('');
});
