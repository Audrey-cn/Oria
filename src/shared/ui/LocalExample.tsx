import { useState, useRef, useLayoutEffect, useId } from 'react';
import {
  ChevronDown,
  ClipboardCheck,
  ClipboardCopy,
  FileText,
  ListChecks,
  Sparkles,
} from 'lucide-react';
import './LocalExample.css';

export type LocalExampleLanguage = 'zh' | 'en';

export interface LocalExampleProps {
  language: LocalExampleLanguage;
  /** Start expanded (first-run screens open it from a button). */
  defaultOpen?: boolean;
  /** Quiet inline hint beside the toggle label; keeps the toggle's accessible name. */
  subtitle?: string;
  className?: string;
}

const LOCAL_EXAMPLE_COPY = {
  zh: {
    open: '看本地示例',
    close: '收起本地示例',
    title: '本地示例',
    inputLabel: '示例输入',
    input: '上周活动报名 36 人，星期五前确认场地，小林问是否备雨具',
    notice: '示例已提前写好，无需密钥。不会读取文件、连接模型或发送消息。',
    rules: '你可以把笔记变成待办清单。这里不会替你订场地，也不会回复小林。',
    done: '已知信息',
    todos: '接下来做两件事',
    doneItems: ['已有 36 人报名。'],
    todoItems: [
      { text: '星期五前确认场地。', confirm: '按 36 人核对容量，再确认预订。' },
      { text: '回复小林：是否备雨具。', confirm: '先查活动当天的天气，再答复小林。' },
    ],
    confirmBadge: '待确认',
    copyExample: '复制示例待办',
    copied: '已复制到剪贴板',
    copyFailed: '复制失败，请选中清单手动复制',
    notesLabel: '粘贴一段简短笔记（按行整理成清单）',
    notesPlaceholder: '例如：\n买咖啡豆\n回复邮件',
    organize: '整理成清单',
    clear: '清空',
    notesHint: '每行一件事。跳过空行和 # 开头的行。笔记只在本机整理，不会保存。',
    notesEmpty: '没有可整理的行，请每行写一件事。',
    notesMax: '每次整理 200 条，多出的内容留在输入框里。',
    listLabel: '我的本地清单',
    listEmpty: '清单为空，先整理笔记或复制示例待办。',
    toggleItem: '勾选',
    copyList: '复制清单',
    manualLabel: '手动复制',
  },
  en: {
    open: 'See a local example',
    close: 'Hide the local example',
    title: 'Local example',
    inputLabel: 'Example input',
    input:
      '36 people signed up for last week’s event; confirm the venue before Friday; Xiaolin asks whether to prepare rain gear',
    notice:
      'This example was written in advance. It needs no key, reads no files and sends nothing.',
    rules: 'Turn notes into a checklist. This demo will not book the venue or reply to Xiaolin.',
    done: 'What we know',
    todos: 'Two things to do',
    doneItems: ['36 people have signed up.'],
    todoItems: [
      { text: 'Confirm the venue before Friday.', confirm: 'Confirm whether the venue is booked' },
      { text: 'Reply to Xiaolin about rain gear.', confirm: 'Confirm the rain gear arrangement' },
    ],
    confirmBadge: 'Needs confirmation',
    copyExample: 'Copy example to-dos',
    copied: 'Copied to clipboard',
    copyFailed: 'Copy failed — select the list and copy manually',
    notesLabel: 'Paste a short note (split into one line per item)',
    notesPlaceholder: 'e.g.\nBuy coffee beans\nReply to email',
    organize: 'Turn into a list',
    clear: 'Clear',
    notesHint:
      'Use one line per task. Blank lines and lines starting with # are skipped. Notes stay on this device and are not saved.',
    notesEmpty: 'Nothing to organize — write one item per line.',
    notesMax: 'Added 200 tasks. The remaining lines are still in the input.',
    listLabel: 'My local list',
    listEmpty: 'The list is empty. Turn a note into a list or copy the example to-dos.',
    toggleItem: 'Toggle',
    copyList: 'Copy list',
    manualLabel: 'Manual copy',
  },
} as const;

const MAX_LINES = 200;

/** Split notes into one item per line; skips blanks and `#` comments. Never interprets text. */
export function organizeLocalNotes(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'))
    .slice(0, MAX_LINES);
}

interface LocalListEntry {
  id: number;
  text: string;
  checked: boolean;
}

/** Merge organized note lines into the list, keeping existing check states and ids. */
function appendLocalItems(current: LocalListEntry[], lines: string[], startId: number) {
  return [
    ...current,
    ...lines.map((text, index) => ({ id: startId + index, text, checked: false })),
  ];
}

function buildChecklistText(items: Array<{ text: string; checked: boolean }>): string {
  return items.map((item) => `- [${item.checked ? 'x' : ' '}] ${item.text}`).join('\n');
}

async function writeClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Offline, pre-written first-run example. Pure UI: it performs no network,
 * file or send action and can be reused in empty states on both surfaces.
 * Clipboard writes only happen on an explicit user action and report success.
 */
export function LocalExample({
  language,
  defaultOpen = false,
  subtitle,
  className,
}: LocalExampleProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [notes, setNotes] = useState('');
  const [items, setItems] = useState<LocalListEntry[]>([]);
  const [notesError, setNotesError] = useState<'empty' | 'max' | null>(null);
  const [feedback, setFeedback] = useState<'copied' | 'failed' | null>(null);
  const inputId = useId();
  const [seen, setSeen] = useState(defaultOpen);
  const [copyTarget, setCopyTarget] = useState<'example' | 'list'>('example');
  const nextId = useRef(0);
  const example = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (open) example.current?.scrollIntoView?.({ block: 'nearest' });
  }, [open]);
  const copy = LOCAL_EXAMPLE_COPY[language === 'zh' ? 'zh' : 'en'];

  const summary =
    language === 'zh'
      ? '报名笔记可以整理成两条待办。订场地、回复小林都需要你自己确认，不会自动执行。'
      : 'Two to-dos from the signup notes. Oria has not booked a venue or replied to Xiaolin.';
  const addNotes = () => {
    const lines = organizeLocalNotes(notes);
    const remaining = notes
      .split(/\r?\n/)
      .filter((line) => line.trim() && !line.trim().startsWith('#'))
      .slice(MAX_LINES);
    const overflow = remaining.length > 0;
    if (lines.length === 0) {
      setNotesError('empty');
      return;
    }
    setNotesError(overflow ? 'max' : null);
    const startId = nextId.current;
    nextId.current += lines.length;
    setItems((current) => appendLocalItems(current, lines, startId));
    setFeedback(null);
    setNotes(remaining.join('\n'));
  };

  const copyExampleTodos = () => {
    setCopyTarget('example');
    setFeedback(null);
    void writeClipboard(
      buildChecklistText(copy.todoItems.map((item) => ({ text: item.text, checked: false })))
    ).then((ok) => setFeedback(ok ? 'copied' : 'failed'));
  };

  const copyList = () => {
    setCopyTarget('list');
    setFeedback(null);
    void writeClipboard(buildChecklistText(items)).then((ok) =>
      setFeedback(ok ? 'copied' : 'failed')
    );
  };

  const toggleItem = (id: number) => {
    setItems((current) =>
      current.map((item) => (item.id === id ? { ...item, checked: !item.checked } : item))
    );
    setFeedback(null);
  };

  return (
    <section ref={example} className={className ? `local-example ${className}` : 'local-example'}>
      <button
        type="button"
        className="local-example-toggle"
        aria-expanded={open}
        aria-label={subtitle ? (open ? copy.close : copy.open) : undefined}
        onClick={() => {
          setSeen(true);
          setOpen((current) => !current);
        }}
      >
        <FileText size={14} strokeWidth={1.75} aria-hidden="true" />
        <span className="local-example-toggle-label">{open ? copy.close : copy.open}</span>
        {subtitle && (
          <span className="local-example-toggle-subtitle" aria-hidden="true">
            {subtitle}
          </span>
        )}
        <ChevronDown
          size={14}
          strokeWidth={1.75}
          aria-hidden="true"
          data-open={open || undefined}
        />
      </button>
      {seen && !open && <p className="local-example-hint">{summary}</p>}
      {open && (
        <div className="local-example-body">
          <p className="local-example-label">{copy.title}</p>
          <blockquote className="local-example-input">
            <span className="local-example-label">{copy.inputLabel}</span>
            <span>{copy.input}</span>
          </blockquote>
          <p className="local-example-notice">
            <Sparkles size={12} strokeWidth={1.75} aria-hidden="true" /> {copy.notice}
          </p>
          <p className="local-example-rules" role="note">
            {copy.rules}
          </p>
          <div className="local-example-section">
            <p className="local-example-label">{copy.done}</p>
            <ul>
              {copy.doneItems.map((item) => (
                <li key={item} className="local-example-done" data-kind="done">
                  {item}
                </li>
              ))}
            </ul>
          </div>
          <div className="local-example-section">
            <p className="local-example-label">{copy.todos}</p>
            <ul>
              {copy.todoItems.map((item) => (
                <li key={item.text} className="local-example-todo" data-kind="todo">
                  <span>{item.text}</span>
                  <span className="local-example-badge">{copy.confirmBadge}</span>
                  <span className="local-example-detail">{item.confirm}</span>
                </li>
              ))}
            </ul>
            <button type="button" className="local-example-action" onClick={copyExampleTodos}>
              <ClipboardCopy size={12} strokeWidth={1.75} aria-hidden="true" />
              <span>{copy.copyExample}</span>
            </button>
            {copyTarget === 'example' && feedback === 'copied' && (
              <p role="status" className="local-example-feedback">
                <span>{copy.copied}</span> · {summary}
              </p>
            )}
          </div>

          <div className="local-example-section">
            <label className="local-example-label" htmlFor={inputId}>
              {copy.notesLabel}
            </label>
            <textarea
              id={inputId}
              className="local-example-notes"
              value={notes}
              placeholder={copy.notesPlaceholder}
              rows={3}
              onChange={(event) => setNotes(event.target.value)}
            />
            <p className="local-example-hint">{copy.notesHint}</p>
            {notesError && (
              <p className="local-example-error" role="alert">
                {notesError === 'max' ? copy.notesMax : copy.notesEmpty}
              </p>
            )}
            <div className="local-example-actions">
              <button type="button" className="local-example-action" onClick={addNotes}>
                <ListChecks size={12} strokeWidth={1.75} aria-hidden="true" />
                <span>{copy.organize}</span>
              </button>
              <button
                type="button"
                className="local-example-action"
                onClick={() => {
                  setNotes('');
                  setNotesError(null);
                }}
              >
                {copy.clear}
              </button>
            </div>
          </div>

          <div className="local-example-section">
            <p className="local-example-label">
              {copy.listLabel}
              {items.length > 0 ? ` (${items.length})` : ''}
            </p>
            {items.length === 0 ? (
              <p className="local-example-hint">{copy.listEmpty}</p>
            ) : (
              <ul className="local-example-checklist">
                {items.map((item) => (
                  <li key={item.id} className="local-example-item" data-kind="local">
                    <label className="local-example-check">
                      <input
                        type="checkbox"
                        className="local-example-sr-only"
                        checked={item.checked}
                        aria-label={`${copy.toggleItem}: ${item.text}`}
                        onChange={() => toggleItem(item.id)}
                      />
                      <span className="local-example-check-box" aria-hidden="true">
                        {item.checked ? <ClipboardCheck size={12} strokeWidth={1.75} /> : null}
                      </span>
                      <span
                        className="local-example-item-text"
                        data-checked={item.checked || undefined}
                      >
                        {item.text}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
            {items.length > 0 && (
              <button type="button" className="local-example-action" onClick={copyList}>
                <ClipboardCopy size={12} strokeWidth={1.75} aria-hidden="true" />
                <span>{copy.copyList}</span>
              </button>
            )}
            {feedback && (feedback === 'failed' || copyTarget === 'list') && (
              <p
                className="local-example-feedback"
                data-state={feedback}
                role={feedback === 'copied' ? 'status' : 'alert'}
              >
                {feedback === 'copied' ? copy.copied : copy.copyFailed}
              </p>
            )}
            {feedback === 'failed' && (
              <>
                <p className="local-example-label">{copy.manualLabel}</p>
                <pre
                  className="local-example-manual"
                  aria-label={copy.manualLabel}
                  onClick={(event) => {
                    const range = document.createRange();
                    range.selectNodeContents(event.currentTarget);
                    const selection = window.getSelection();
                    selection?.removeAllRanges();
                    selection?.addRange(range);
                  }}
                >
                  {buildChecklistText(
                    copyTarget === 'list'
                      ? items
                      : copy.todoItems.map((item) => ({ text: item.text, checked: false }))
                  )}
                </pre>
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
