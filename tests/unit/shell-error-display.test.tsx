import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { formatBotUserError } from '../../src/modules/bot-shell/model/botErrorFormatting';
import { BotRoutineRow } from '../../src/modules/bot-shell/components/BotRoutineRow';
import { formatOriaCoreDesktopError } from '../../src/modules/oria-shell/hooks/oriaCoreDesktopErrorFormatting';
import { PreviewLauncher } from '../../src/modules/oria-shell/components/PreviewLauncher';
import { i18n } from '../../src/shared/i18n';
import { formatOriaCoreComposerError } from '../../src/shared/lib/oria-core/composer-errors';
import { ErrorBoundary } from '../../src/shared/ui/ErrorBoundary';

const failure = 'Revision conflict while loading /Users/example/session.json?token=private-token';

describe.each([
  ['Workbench', formatOriaCoreComposerError],
  ['Bot', formatBotUserError],
] as const)('%s display safety', (_, format) => {
  it.each([
    failure,
    'Provider failed. OPENAI_API_KEY=private-value',
    '文件读取失败：/Users/example/session.json',
    'Failed to read C:\\Users\\example\\settings.json',
    'Failed to mount \\\\private\\share\\data',
    'Provider said: {"api_key":"private-key"}',
    'Conflicting credential. Authorization: Bearer private-value',
    'Unexpected response sk-private0123456789',
    'Traceback (most recent call last):\n  File "private.py", line 5',
    'Error: bad argument\n    at privateFn (bundle.js:44:8)',
    '    at privateFn (bundle.js:44:8)',
    "Error occurred in handler for 'workspace:read': Error: " + failure,
    "Error invoking remote method 'oria-engine:send-message': Error: " + failure,
    "TypeError: Cannot read properties of undefined (reading 'private')",
    "No handler registered for 'oria-engine:private'",
  ])('does not echo diagnostics from %s', (input) => {
    expect(format(input, 'en')).toBe('Something went wrong. Try again or run diagnostics.');
    expect(format(input, 'zh')).toBe('操作失败，请重试或运行诊断。');
  });

  it.each([
    ['SQLITE_BUSY: database is locked: /Users/example/db', /数据库.*稍后/, /database.*try again/i],
    ['ENOENT: no such file or directory, open /Users/example', /文件.*重试/, /file.*try again/i],
    ['ENOSPC: write /home/private', /磁盘.*重试/, /disk.*try again/i],
    [
      'Oria Core JSON-RPC request session.history timed out after 30000ms',
      /超时.*重试/,
      /timed out.*try again/i,
    ],
    [
      'CLI authentication failed: token=private',
      /命令行.*登录/,
      /CLI authentication failed.*sign in/i,
    ],
    ['File access denied: /Users/example/key', /文件权限/, /file access denied.*permissions/i],
    ['HTTP 401: API key=private', /模型设置/, /Model Settings/],
    ['ECONNRESET: private-host', /网络/, /connection/i],
  ] as const)('gives actionable recovery without echoing %s', (input, zh, en) => {
    for (const [language, match] of [
      ['en', en],
      ['zh', zh],
    ] as const) {
      const text = format(input, language);
      expect(text).toMatch(match);
      expect(text).not.toMatch(/private|JSON-RPC|SQLITE|ENOSPC|ENOENT/);
    }
  });

  it('keeps useful business messages intact', () => {
    const copy = 'Revision conflict. Reopen this document to see the latest version.';
    expect(format(copy, 'en')).toBe(copy);
  });
});

it('does not insert a private path into model guidance or filter normal conversation text', () => {
  const wire = "Model '/Users/example/models/test' is not available.";
  expect(formatOriaCoreDesktopError(wire, 'zh')).not.toContain('private');
  const reply = '日志中出现如下错误。\n' + failure;
  expect(formatOriaCoreDesktopError(reply, 'zh')).toBe(reply);
});

it('keeps render failures out of the DOM while preserving diagnostics and retry', () => {
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  const onError = vi.fn();
  let broken = true;
  function Child() {
    if (broken) throw new Error(failure);
    return <span>Recovered</span>;
  }
  try {
    const { container } = render(
      <ErrorBoundary onError={onError}>
        <Child />
      </ErrorBoundary>
    );
    expect(container.innerHTML).not.toContain('private');
    expect(onError.mock.calls[0]?.[0].message).toBe(failure);
    broken = false;
    fireEvent.click(screen.getByRole('button', { name: i18n.t('settings.oriaCoreInit.retry') }));
    expect(screen.getByText('Recovered')).toBeTruthy();
  } finally {
    spy.mockRestore();
  }
});

it('keeps the file preview form usable after a failed read', async () => {
  const open = vi
    .fn()
    .mockRejectedValueOnce(new Error('ENOENT: /Users/example'))
    .mockResolvedValue(undefined);
  render(<PreviewLauncher language="zh" onOpen={open} onShowFiles={vi.fn()} />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'report.md' } });
  fireEvent.click(screen.getByRole('button', { name: '打开' }));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).not.toContain('private');
  expect(alert.textContent).toContain('文件');
  fireEvent.click(screen.getByRole('button', { name: '打开' }));
  expect(open).toHaveBeenCalledTimes(2);
  await waitFor(() =>
    expect(screen.getByRole('button', { name: '打开' })).toHaveProperty('disabled', false)
  );
  expect(screen.queryByRole('alert')).toBeNull();
});

it('formats stored routine failures when replaying Bot activity', () => {
  render(
    <BotRoutineRow
      language="zh"
      routine={{ id: 'job', profile: null, name: 'Report', lastError: failure }}
    />
  );
  expect(screen.queryByText(/private/)).toBeNull();
  expect(screen.getByText('操作失败，请重试或运行诊断。')).toBeTruthy();
});
