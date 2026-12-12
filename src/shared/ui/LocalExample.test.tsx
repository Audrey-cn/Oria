import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalExample, organizeLocalNotes } from './LocalExample';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function stubClipboard() {
  const writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());
  vi.stubGlobal('navigator', {
    ...globalThis.navigator,
    clipboard: { writeText },
  });
  return writeText;
}

describe('organizeLocalNotes', () => {
  it('splits by line and skips blank lines and # comments without interpreting text', () => {
    expect(organizeLocalNotes('买咖啡豆\n\n  # 注释\r\n回复邮件  \n')).toEqual([
      '买咖啡豆',
      '回复邮件',
    ]);
    expect(organizeLocalNotes('   ')).toEqual([]);
  });

  it('limits to the first 200 lines', () => {
    const input = Array.from({ length: 205 }, (_, i) => `item ${i}`).join('\n');
    expect(organizeLocalNotes(input)).toHaveLength(200);
  });
});

describe('LocalExample', () => {
  it('starts collapsed and expands and collapses on the toggle in zh', () => {
    render(<LocalExample language="zh" />);
    expect(screen.queryByText('示例输入')).toBeNull();
    const toggle = screen.getByRole('button', { name: '看本地示例' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(toggle);
    const expanded = screen.getByRole('button', { name: '收起本地示例' });
    expect(expanded.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('上周活动报名 36 人，星期五前确认场地，小林问是否备雨具')).toBeTruthy();

    fireEvent.click(expanded);
    expect(screen.getByRole('button', { name: '看本地示例' }).getAttribute('aria-expanded')).toBe(
      'false'
    );
    expect(screen.queryByText('示例输入')).toBeNull();
  });

  it('can open straight away and separates prewritten results from to-dos needing confirmation', () => {
    render(<LocalExample language="zh" defaultOpen />);
    expect(screen.getByRole('button', { name: '收起本地示例' }).getAttribute('aria-expanded')).toBe(
      'true'
    );
    expect(screen.getByText('已知信息')).toBeTruthy();
    expect(screen.getByText('接下来做两件事')).toBeTruthy();
    const done = document.querySelectorAll('[data-kind="done"]');
    const todos = document.querySelectorAll('[data-kind="todo"]');
    expect(done.length).toBeGreaterThan(0);
    expect(todos).toHaveLength(2);
    for (const todo of todos) expect(within(todo as HTMLElement).getByText('待确认')).toBeTruthy();
    expect(
      screen.getByText('示例已提前写好，无需密钥。不会读取文件、连接模型或发送消息。')
    ).toBeTruthy();
  });

  it('states the local-only rules: no understanding, no model, no permission, no sending, no persistence', () => {
    render(<LocalExample language="zh" defaultOpen />);
    expect(
      screen.getByText('你可以把笔记变成待办清单。这里不会替你订场地，也不会回复小林。')
    ).toBeTruthy();
  });

  it('renders English copy and performs no IO or submissions on render', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const writeText = stubClipboard();
    const storageBefore = window.localStorage.length;
    const { container } = render(<LocalExample language="en" defaultOpen />);
    expect(screen.getByText('Local example')).toBeTruthy();
    expect(screen.getByText('What we know')).toBeTruthy();
    expect(screen.getByText('Two things to do')).toBeTruthy();
    expect(
      screen.getByText(
        'Turn notes into a checklist. This demo will not book the venue or reply to Xiaolin.'
      )
    ).toBeTruthy();
    expect(container.querySelectorAll('form')).toHaveLength(0);
    expect(container.querySelectorAll('button[type="submit"]')).toHaveLength(0);
    const links = screen.queryAllByRole('link', { name: /open|settings|continue/i });
    expect(links).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(writeText).not.toHaveBeenCalled();
    expect(window.localStorage.length).toBe(storageBefore);
  });

  it('copies the example to-dos only on explicit action and confirms success', async () => {
    const writeText = stubClipboard();
    render(<LocalExample language="zh" defaultOpen />);
    expect(screen.queryByText('已复制到剪贴板')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '复制示例待办' }));
    await screen.findByText('已复制到剪贴板');
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(
      '- [ ] 星期五前确认场地。\n- [ ] 回复小林：是否备雨具。'
    );
  });

  it('shows a manual-copy fallback when the clipboard fails', async () => {
    vi.stubGlobal('navigator', {
      ...globalThis.navigator,
      clipboard: { writeText: vi.fn(() => Promise.reject(new Error('denied'))) },
    });
    render(<LocalExample language="zh" defaultOpen />);
    fireEvent.click(screen.getByRole('button', { name: '复制示例待办' }));
    await screen.findByText('复制失败，请选中清单手动复制');
    // The manual area is always available and user-selectable.
    const manual = screen.getByLabelText('手动复制');
    expect(manual.textContent).toContain('星期五前确认场地。');
    fireEvent.click(manual);
    expect(window.getSelection()?.toString()).toContain('星期五前确认场地。');
  });

  it('turns pasted notes into a local checklist that can be checked and copied', async () => {
    const writeText = stubClipboard();
    render(<LocalExample language="zh" defaultOpen />);
    expect(screen.getByText('清单为空，先整理笔记或复制示例待办。')).toBeTruthy();

    const textarea = screen.getByLabelText(
      '粘贴一段简短笔记（按行整理成清单）'
    ) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '买咖啡豆\n\n# 注释\n回复邮件' } });
    fireEvent.click(screen.getByRole('button', { name: '整理成清单' }));

    const items = document.querySelectorAll('[data-kind="local"]');
    expect(items).toHaveLength(2);
    expect(textarea.value).toBe('');
    expect(screen.getByText('买咖啡豆')).toBeTruthy();
    expect(screen.getByText('回复邮件')).toBeTruthy();

    fireEvent.click(screen.getByRole('checkbox', { name: '勾选: 买咖啡豆' }));
    expect(
      (screen.getByRole('checkbox', { name: '勾选: 买咖啡豆' }) as HTMLInputElement).checked
    ).toBe(true);
    expect(
      (screen.getByRole('checkbox', { name: '勾选: 回复邮件' }) as HTMLInputElement).checked
    ).toBe(false);
    expect(document.querySelector('.local-example-item-text[data-checked="true"]')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '复制清单' }));
    await screen.findByText('已复制到剪贴板');
    expect(writeText).toHaveBeenLastCalledWith('- [x] 买咖啡豆\n- [ ] 回复邮件');
    expect(screen.queryAllByRole('button', { name: /保存|提交|发送/ })).toHaveLength(0);
  });

  it('keeps excess notes in the draft and does not drop an entry when a second batch is added', () => {
    render(<LocalExample language="en" defaultOpen />);
    const box = screen.getByLabelText(
      'Paste a short note (split into one line per item)'
    ) as HTMLTextAreaElement;
    fireEvent.change(box, {
      target: { value: Array.from({ length: 201 }, (_, i) => 'item ' + i).join('\n') },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Turn into a list' }));
    expect(box.value).toBe('item 200');
    fireEvent.click(screen.getByRole('button', { name: 'Turn into a list' }));
    expect(document.querySelectorAll('[data-kind="local"]')).toHaveLength(201);
    expect(box.value).toBe('');
  });

  it('keeps existing items when adding more notes and reports an empty note', () => {
    render(<LocalExample language="en" defaultOpen />);
    fireEvent.click(screen.getByRole('button', { name: 'Turn into a list' }));
    expect(screen.getByRole('alert').textContent).toBe(
      'Nothing to organize — write one item per line.'
    );
    const textarea = screen.getByLabelText('Paste a short note (split into one line per item)');
    fireEvent.change(textarea, { target: { value: 'Task A' } });
    fireEvent.click(screen.getByRole('button', { name: 'Turn into a list' }));
    fireEvent.change(textarea, { target: { value: 'Task B' } });
    fireEvent.click(screen.getByRole('button', { name: 'Turn into a list' }));
    expect(document.querySelectorAll('[data-kind="local"]')).toHaveLength(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
