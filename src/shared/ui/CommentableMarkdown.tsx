import { createContext, createElement, useContext, useMemo, useRef, useState } from 'react';
import type { ElementType, ReactNode } from 'react';
import type { Element, ElementContent } from 'hast';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Plus } from 'lucide-react';
import { useEscapeDismissLayer } from '../hooks/useEscapeDismissLayer';
import { MarkdownCallout } from './MarkdownCallout';
import { remarkCallouts } from '../lib/remarkCallouts';
import './proposal-card.css';

type Language = 'zh' | 'en';
type SendFeedback = (summary: string) => void | Promise<void>;
interface DocumentComment {
  id: number;
  anchor: string;
  context: string;
  comment: string;
}

export function useDocumentComments(documentKey: string) {
  const [documents, setDocuments] = useState<Record<string, DocumentComment[]>>({});
  const nextId = useRef(0);
  const sending = useRef(false);
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<{ key: string; message: string } | null>(null);
  const items = documents[documentKey] ?? [];

  function change(update: (items: DocumentComment[]) => DocumentComment[]) {
    setDocuments((previous) => ({
      ...previous,
      [documentKey]: update(previous[documentKey] ?? []),
    }));
    setError((previous) => (previous?.key === documentKey ? null : previous));
  }

  async function submit(path: string, language: Language, send: SendFeedback) {
    if (!items.length || sending.current) return;
    const submitted = new Set(items);
    const heading = language === 'zh' ? '文档批注' : 'Document feedback';
    const summary = `${heading}: ${path}\n\n${items
      .map(
        (item, index) =>
          `${index + 1}.\n${item.context
            .split(/\r?\n/)
            .map((line) => `> ${line}`)
            .join('\n')}\n\n${item.comment}`
      )
      .join('\n\n')}`;
    sending.current = true;
    setIsSending(true);
    setError(null);
    try {
      await send(summary);
      change((current) => current.filter((item) => !submitted.has(item)));
    } catch (cause) {
      setError({
        key: documentKey,
        message:
          cause instanceof Error
            ? cause.message
            : language === 'zh'
              ? '无法发送批注。'
              : 'Unable to send feedback.',
      });
    } finally {
      sending.current = false;
      setIsSending(false);
    }
  }

  return {
    items,
    add(anchor: string, context: string, comment: string) {
      const item = { id: ++nextId.current, anchor, context, comment: comment.trim() };
      if (item.comment) change((current) => [...current, item]);
    },
    update(id: number, text: string) {
      const comment = text.trim();
      if (comment)
        change((current) => current.map((item) => (item.id === id ? { ...item, comment } : item)));
    },
    remove(id: number) {
      change((current) => current.filter((item) => item.id !== id));
    },
    clear() {
      change(() => []);
    },
    submit,
    sending: isSending,
    error: error?.key === documentKey ? error.message : null,
  };
}

type DocumentComments = ReturnType<typeof useDocumentComments>;

export const documentReviewPrimaryClass = 'ncc-document-review-primary';

export function DocumentReviewActions({
  language,
  comments,
  path,
  onSend,
  onProceed,
  proceedLabel,
  disabled,
  primaryClassName = documentReviewPrimaryClass,
}: {
  language: Language;
  comments: DocumentComments;
  path: string;
  onSend?: SendFeedback;
  onProceed?: () => void;
  proceedLabel?: string;
  disabled?: boolean;
  primaryClassName?: string;
}) {
  const count = comments.items.length;
  const zh = language === 'zh';
  if (!count && !onProceed) return null;
  return (
    <>
      {count > 0 && (
        <button
          type="button"
          disabled={comments.sending}
          onClick={comments.clear}
          className="shrink-0 rounded px-2 py-1 text-xs text-text-500 hover:bg-control-hover disabled:opacity-40"
        >
          {zh ? '清空' : 'Clear'}
        </button>
      )}
      <button
        type="button"
        className={primaryClassName}
        disabled={disabled || comments.sending || (count > 0 && !onSend)}
        onClick={() => {
          if (count && onSend) void comments.submit(path, language, onSend);
          else if (!count) onProceed?.();
        }}
      >
        {count
          ? `${zh ? '提交修改意见' : onProceed ? 'Submit Review' : 'Submit Feedback'} (${count})`
          : (proceedLabel ?? (zh ? '批准执行' : 'Proceed'))}
      </button>
    </>
  );
}

const commentCopy = {
  en: {
    add: 'Add comment: ',
    form: 'Add document comment',
    editForm: 'Edit document comment',
    field: 'Comment',
    placeholder: 'Suggest a change to this block… (⌘Enter to save)',
    save: 'Save comment',
    cancel: 'Cancel',
    edit: 'Edit',
    remove: 'Delete',
  },
  zh: {
    add: '添加批注：',
    form: '添加文档批注',
    editForm: '编辑文档批注',
    field: '批注',
    placeholder: '针对此段添加修改建议… (⌘Enter 保存)',
    save: '添加批注',
    cancel: '取消',
    edit: '编辑',
    remove: '删除',
  },
} as const;

const blockClasses = {
  p: 'font-normal break-words',
  h1: 'text-[24px] leading-[1.25] font-semibold break-words',
  h2: 'text-[20px] leading-[1.25] font-semibold break-words',
  h3: 'text-[17px] leading-[22px] font-semibold break-words',
  h4: 'text-[17px] leading-[22px] font-semibold break-words',
  h5: 'text-[15px] leading-[20px] font-semibold break-words',
  h6: 'text-[15px] leading-[20px] font-semibold break-words',
  ul: '',
  ol: '',
  table: '',
  pre: '',
  blockquote: 'border-l-2 border-border-subtle pl-3',
};
type BlockTag = keyof typeof blockClasses;

const ReviewContext = createContext<{
  language: Language;
  comments: DocumentComments;
  enabled: boolean;
} | null>(null);
const ContainerBlock = createContext(false);
const commentsPriority = 301;

function blockText(node: ElementContent): string {
  if (node.type === 'text') return node.value;
  if (node.type !== 'element') return '';
  if (node.tagName === 'br') return '\n';
  if (node.tagName === 'img') return String(node.properties.alt ?? '');
  return node.children.map(blockText).join('');
}

function commentContext(tag: BlockTag, node: Element, language: Language) {
  const text = blockText(node)
    .replace(/\n{2,}/g, '\n')
    .trim();
  if (!text) return '';
  const zh = language === 'zh';
  if (tag === 'pre') {
    const code = node.children.find(
      (child) => child.type === 'element' && child.tagName === 'code'
    );
    const classes = code?.type === 'element' ? code.properties.className : undefined;
    const mermaid = Array.isArray(classes) && classes.includes('language-mermaid');
    const label = mermaid ? (zh ? '流程图' : 'Flowchart') : zh ? '代码' : 'Code';
    return `[${label}] ${text.split('\n').slice(0, 2).join('\n').slice(0, 160)}`;
  }
  if (tag === 'table') {
    const rows = node.children.flatMap((section) =>
      section.type === 'element'
        ? section.children
            .filter((row): row is Element => row.type === 'element' && row.tagName === 'tr')
            .slice(0, 1)
        : []
    );
    const summary = rows
      .map((row) =>
        row.children
          .filter((cell) => cell.type === 'element')
          .map(blockText)
          .join(' | ')
      )
      .join(' / ');
    return `[${zh ? '表格' : 'Table'}] ${(summary || text).replace(/\s+/g, ' ').slice(0, 160)}`;
  }
  return text;
}

function CommentEditor({
  language,
  item,
  onSave,
  onClose,
}: {
  language: Language;
  item?: DocumentComment;
  onSave: (draft: string) => void;
  onClose: () => void;
}) {
  const text = commentCopy[language];
  const [draft, setDraft] = useState(item?.comment ?? '');
  const form = useRef<HTMLFormElement>(null);
  useEscapeDismissLayer({
    enabled: true,
    priority: commentsPriority,
    onDismiss: onClose,
    shouldDismiss: (event) =>
      !event.isComposing &&
      event.keyCode !== 229 &&
      event.target instanceof Node &&
      !!form.current?.contains(event.target),
  });

  return (
    <form
      ref={form}
      data-document-comment-editor
      aria-label={item ? text.editForm : text.form}
      onSubmit={(event) => {
        event.preventDefault();
        if (draft.trim()) onSave(draft);
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          event.stopPropagation();
          event.currentTarget.requestSubmit();
        }
      }}
      className="mt-2 rounded-lg border border-accent/30 bg-control/80 p-2.5 text-xs font-normal leading-5"
    >
      <textarea
        autoFocus
        aria-label={text.field}
        placeholder={text.placeholder}
        value={draft}
        rows={2}
        onChange={(event) => setDraft(event.target.value)}
        className="block w-full resize-y rounded border border-border-subtle bg-transparent px-2 py-1 text-text-200 outline-none focus:border-accent"
      />
      <div className="mt-2 flex justify-end gap-1">
        <button
          type="button"
          onClick={onClose}
          className="rounded px-2 py-1 text-text-500 hover:bg-control-hover"
        >
          {text.cancel}
        </button>
        <button
          type="submit"
          disabled={!draft.trim()}
          className="rounded bg-accent px-2 py-1 font-medium text-[var(--oria-accent-fg)] disabled:opacity-40"
        >
          {item ? (language === 'zh' ? '保存批注' : text.save) : text.save}
        </button>
      </div>
    </form>
  );
}

type BlockProps = { node?: Element; children?: ReactNode; className?: string };

function CommentBlock({
  tag,
  node,
  children,
  className,
  component,
  ...props
}: BlockProps & { tag: BlockTag; component?: Components[BlockTag] }) {
  const review = useContext(ReviewContext)!;
  const inContainer = useContext(ContainerBlock);
  const container =
    tag === 'ul' || tag === 'ol' || tag === 'table' || tag === 'blockquote' || tag === 'pre';
  const context = node ? commentContext(tag, node, review.language) : '';
  const anchor = JSON.stringify([tag, node?.position?.start.offset, context]);
  const text = commentCopy[review.language];
  const [editor, setEditor] = useState<'new' | DocumentComment | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const addButton = useRef<HTMLButtonElement | null>(null);
  const close = () => {
    setEditor(null);
    (opener.current?.isConnected ? opener.current : addButton.current)?.focus();
  };
  const enabled = review.enabled && !!context && !inContainer;
  const styles = [blockClasses[tag], className].filter(Boolean).join(' ');
  const block =
    tag === 'blockquote' ? (
      <MarkdownCallout
        kind={node?.properties['data-callout']}
        language={review.language}
        quoteClassName={styles}
      >
        {children}
      </MarkdownCallout>
    ) : (
      createElement(
        (component as ElementType<BlockProps> | undefined) ?? tag,
        {
          ...props,
          ...(component ? { node } : {}),
          className: styles,
        },
        children
      )
    );

  if (!enabled)
    return container ? <ContainerBlock.Provider value>{block}</ContainerBlock.Provider> : block;

  const items = review.comments.items.filter((item) => item.anchor === anchor);
  return (
    <div
      data-comment-block
      className={`group/comment relative pr-7 ${tag === 'p' ? 'mb-3.5' : container ? 'my-2' : 'mb-2.5 mt-6'}`}
    >
      <ContainerBlock.Provider value={inContainer || container}>{block}</ContainerBlock.Provider>
      <button
        type="button"
        ref={addButton}
        aria-label={`${text.add}${context}`}
        title={text.add.trim()}
        aria-expanded={editor === 'new'}
        onClick={(event) => {
          opener.current = event.currentTarget;
          setEditor('new');
        }}
        className="absolute right-1 top-0.5 flex h-5 w-5 items-center justify-center rounded text-text-500 opacity-0 transition-opacity hover:bg-control-hover hover:text-text-200 focus-visible:opacity-100 focus-visible:outline focus-visible:outline-1 focus-visible:outline-accent group-hover/comment:opacity-100 group-focus-within/comment:opacity-100"
      >
        <Plus size={12} aria-hidden />
      </button>
      {editor === 'new' && (
        <CommentEditor
          language={review.language}
          onClose={close}
          onSave={(draft) => {
            review.comments.add(anchor, context, draft);
            close();
          }}
        />
      )}
      {items.map((item) =>
        editor !== 'new' && editor?.id === item.id ? (
          <CommentEditor
            key={item.id}
            language={review.language}
            item={item}
            onClose={close}
            onSave={(draft) => {
              review.comments.update(item.id, draft);
              close();
            }}
          />
        ) : (
          <div
            key={item.id}
            data-anchored-comment
            className="mt-2 flex items-start justify-between gap-2 rounded-lg border border-accent/25 bg-accent/[0.06] px-3 py-2 text-xs text-text-200"
          >
            <div className="flex min-w-0 gap-2">
              <span aria-hidden>💬</span>
              <span className="whitespace-pre-wrap break-words">{item.comment}</span>
            </div>
            <div className="flex shrink-0 gap-2 text-text-500">
              <button
                type="button"
                onClick={(event) => {
                  opener.current = event.currentTarget;
                  setEditor(item);
                }}
              >
                {text.edit}
              </button>
              <button type="button" onClick={() => review.comments.remove(item.id)}>
                {text.remove}
              </button>
            </div>
          </div>
        )
      )}
    </div>
  );
}

function wrapCommentBlocks(components?: Components): Components {
  return {
    ...components,
    ...Object.fromEntries(
      (Object.keys(blockClasses) as BlockTag[]).map((tag) => [
        tag,
        (props: BlockProps) => <CommentBlock {...props} tag={tag} component={components?.[tag]} />,
      ])
    ),
  };
}

export function CommentableMarkdown({
  documentKey,
  language,
  comments,
  enabled = true,
  content,
  components,
  render,
}: {
  documentKey: string;
  language: Language;
  comments: DocumentComments;
  enabled?: boolean;
  content: string;
  components?: Components;
  render?: (wrapComponents: (components: Components) => Components) => ReactNode;
}) {
  const blocks = useMemo(() => wrapCommentBlocks(components), [components]);
  return (
    <ReviewContext.Provider key={documentKey} value={{ comments, language, enabled }}>
      {render ? (
        render(wrapCommentBlocks)
      ) : (
        <ReactMarkdown remarkPlugins={[remarkGfm, remarkCallouts]} components={blocks} skipHtml>
          {content}
        </ReactMarkdown>
      )}
    </ReviewContext.Provider>
  );
}
