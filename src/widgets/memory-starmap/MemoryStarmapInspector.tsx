import type { Link, Parent, Root, Text } from 'mdast';
import { useEffect, useRef, useState } from 'react';
import { Network } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { SKIP, visit } from 'unist-util-visit';
import type { VaultInjectionRecord } from '../../types/electron-api-features';
import { copyText } from '../../shared/utils';
import {
  categories,
  categoryName,
  categoryOf,
  formatTime,
  noteTime,
  safeDate,
  strings,
  wikiPattern,
  type Note,
} from './starmapNotes';

function remarkWikiLinks() {
  return (tree: Root) => {
    visit(tree, (node, index, parent) => {
      if (node.type === 'link' || node.type === 'linkReference') return SKIP;
      if (node.type !== 'text' || index == null || !parent) return;
      const matches = [...node.value.matchAll(wikiPattern())];
      if (!matches.length) return;
      const children: (Text | Link)[] = [];
      let start = 0;
      for (const match of matches) {
        const [whole, target, label] = match;
        if (start < match.index)
          children.push({ type: 'text', value: node.value.slice(start, match.index) });
        children.push({
          type: 'link',
          url: '#',
          children: [{ type: 'text', value: label ?? whole }],
          data: { hProperties: { 'data-starmap-wiki': target } },
        });
        start = match.index + whole.length;
      }
      if (start < node.value.length)
        children.push({ type: 'text', value: node.value.slice(start) });
      (parent as Parent).children.splice(index, 1, ...children);
      return index + children.length;
    });
  };
}

function AiLens({
  note,
  record,
  zh,
  onStatus,
}: {
  note: Note;
  record?: VaultInjectionRecord;
  zh: boolean;
  onStatus: (text: string) => void;
}) {
  const confidence =
    record?.confidence ?? (typeof note.confidence === 'number' ? note.confidence : undefined);
  const share = record?.contextTokens
    ? ((record.tokens / record.contextTokens) * 100).toFixed(1)
    : '';
  const missing = zh ? '无记录' : 'Unavailable';
  const stats = [
    [zh ? '写入来源' : 'Source', typeof note.source === 'string' ? note.source : missing],
    [zh ? '最近注入' : 'Last injected', formatTime(record?.lastInjectedAt, zh) || missing],
    [zh ? '累计注入' : 'Injection count', record?.injectionCount ?? 0],
    [zh ? '命中对话' : 'Conversations', record?.conversationCount ?? 0],
    ['TTL', record?.ttl ?? (zh ? '未设置到期时间' : 'No expiry set')],
  ];
  const budget = 1200;
  return (
    <>
      <div className="starmap-budget">
        <div className="starmap-budget-row">
          <span>{zh ? '注入预算' : 'Injection budget'}</span>
          <strong>
            {record ? record.tokens.toLocaleString() : '—'} <small>/ 1,200 tokens</small>
          </strong>
        </div>
        <progress
          max={budget}
          value={record?.tokens ?? 0}
          data-warning={(record?.tokens ?? 0) > budget / 2}
          aria-label={zh ? '注入预算' : 'Injection budget'}
        />
        <div className="starmap-budget-row">
          <span>
            {zh ? '占本轮上下文' : 'Share of turn context'} {share ? `${share}%` : '—'}
          </span>
          <span>
            {zh ? '置信度' : 'Confidence'}{' '}
            {confidence === undefined ? '—' : `${Math.round(confidence * 100)}%`}
          </span>
        </div>
      </div>
      <h3 className="starmap-insp-subheading">
        {zh ? '注入给模型的原文' : 'Exact model injection'}
        {record && (
          <button
            className="starmap-copy"
            type="button"
            onClick={() => {
              void copyText(record.payload).then((ok) =>
                onStatus(
                  ok
                    ? zh
                      ? '已复制注入原文'
                      : 'Injection copied'
                    : zh
                      ? '复制失败'
                      : 'Could not copy injection'
                )
              );
            }}
          >
            {zh ? '复制' : 'Copy'}
          </button>
        )}
      </h3>
      {record ? (
        <pre className="starmap-code">
          <code>{record.payload}</code>
        </pre>
      ) : (
        <p className="starmap-insp-muted">
          {zh ? '尚无该节点的注入记录。' : 'No injection recorded for this node yet.'}
        </p>
      )}
      <h3 className="starmap-insp-subheading">{zh ? '注入记录' : 'Injection record'}</h3>
      <dl className="starmap-provenance">
        {stats.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

export type MemoryStarmapReference = {
  id: string;
  title: string;
  content: string;
  category: string;
};

export function MemoryStarmapInspector({
  zh,
  closed,
  note,
  creating,
  record,
  outgoing,
  incoming,
  resolve,
  onSelect,
  onStatus,
  onSave,
  onDelete,
  onCreate,
  onCancelCreate,
  onReferenceInChat,
}: {
  zh: boolean;
  closed: boolean;
  note?: Note;
  creating?: boolean;
  record?: VaultInjectionRecord;
  outgoing: Note[];
  incoming: Note[];
  resolve: (link: string) => Note | undefined;
  onSelect: (id: string) => void;
  onStatus: (text: string) => void;
  onSave?: (note: Note) => Promise<void>;
  onDelete?: (note: Note) => Promise<void>;
  onCreate?: (note: Note) => Promise<void>;
  onCancelCreate?: () => void;
  onReferenceInChat?: (note: MemoryStarmapReference) => void;
}) {
  const [ai, setAi] = useState(false);
  const [draft, setDraft] = useState<Note>();
  const [creatingDraft, setCreatingDraft] = useState<Note>({
    id: '',
    title: '',
    category: 'preference',
    body: '',
  });
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [saving, setSaving] = useState(false);
  const titleInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!creating) return;
    setCreatingDraft({ id: '', title: '', category: 'preference', body: '' });
    titleInput.current?.focus();
  }, [creating]);
  useEffect(() => setConfirmDelete(false), [note?.id, creating, closed]);
  const activeDraft = draft?.id === note?.id ? draft : undefined;
  const lens = (
    <div className="starmap-segment starmap-lens" aria-label={zh ? '检查器视图' : 'Inspector view'}>
      <button type="button" aria-pressed={!ai} onClick={() => setAi(false)}>
        {zh ? '人类视图' : 'Human view'}
      </button>
      <button type="button" aria-pressed={ai} onClick={() => setAi(true)}>
        {zh ? 'AI 视图' : 'AI view'}
      </button>
    </div>
  );
  const editor = (
    value: Note,
    update: (next: Note) => void,
    cancel: () => void,
    submit: () => Promise<void>,
    submitLabel: string
  ) => (
    <form
      className="starmap-insp-body starmap-editor"
      onSubmit={(event) => {
        event.preventDefault();
        if (saving || !value.title.trim() || !value.body.trim()) return;
        setSaving(true);
        void submit()
          .catch(() => undefined)
          .finally(() => setSaving(false));
      }}
    >
      <label>
        {zh ? '标题' : 'Title'}
        <input
          ref={titleInput}
          required
          value={value.title}
          onChange={(event) => update({ ...value, title: event.target.value })}
        />
      </label>
      <label>
        {zh ? '分类' : 'Category'}
        <select
          value={categoryOf(value)}
          onChange={(event) => update({ ...value, category: event.target.value })}
        >
          {categories.map(({ id, zh: label, en }) => (
            <option key={id} value={id}>
              {zh ? label : en}
            </option>
          ))}
        </select>
      </label>
      <label>
        {zh ? '内容' : 'Body'}
        <textarea
          required
          rows={10}
          value={value.body}
          onChange={(event) => update({ ...value, body: event.target.value })}
        />
      </label>
      <div className="starmap-edit-controls">
        <button
          className="starmap-action"
          type="submit"
          disabled={saving || !value.title.trim() || !value.body.trim()}
        >
          {submitLabel}
        </button>
        <button className="starmap-action" type="button" disabled={saving} onClick={cancel}>
          {zh ? '取消' : 'Cancel'}
        </button>
      </div>
    </form>
  );
  const renderLinks = (items: Note[], label: string) =>
    items.length > 0 && (
      <section>
        <h3 className="starmap-insp-subheading">{label}</h3>
        <div className="starmap-links">
          {items.map((linked) => (
            <button
              type="button"
              className="starmap-link-chip"
              key={linked.id}
              onClick={() => onSelect(linked.id)}
            >
              <span
                className="starmap-type-dot"
                data-kind={categoryOf(linked)}
                aria-hidden="true"
              />
              {linked.title}
            </button>
          ))}
        </div>
      </section>
    );
  const sources = note
    ? [
        ...new Set([
          ...(typeof note.source === 'string' ? [note.source] : []),
          ...strings(note.source_refs),
          ...strings(note.artifact_refs),
          ...strings(note.thread_refs),
        ]),
      ]
    : [];
  const timestamp = note && noteTime(note);
  const updated = timestamp ? safeDate(timestamp) : undefined;
  return (
    <aside
      className="starmap-inspector bg-surface-card"
      aria-hidden={closed}
      inert={closed}
      aria-label={zh ? '记忆检查器' : 'Memory inspector'}
    >
      <div className="starmap-inspector-inner">
        {creating ? (
          <>
            <header className="starmap-insp-head">
              <h1>{zh ? '新建记忆' : 'New memory'}</h1>
            </header>
            {editor(
              creatingDraft,
              setCreatingDraft,
              () => onCancelCreate?.(),
              async () => {
                await onCreate?.(creatingDraft);
              },
              zh ? '创建' : 'Create'
            )}
          </>
        ) : note ? (
          <>
            <header className="starmap-insp-head">
              <div className="starmap-insp-meta">
                <span className="starmap-type-badge" data-kind={categoryOf(note)}>
                  <span className="starmap-type-dot" aria-hidden="true" />
                  {categoryName(note, zh)}
                </span>
                {updated && (
                  <time dateTime={updated.toISOString()}>{formatTime(timestamp, zh)}</time>
                )}
                <span>
                  {new Set([...outgoing, ...incoming].map(({ id }) => id)).size}{' '}
                  {zh ? '条关联' : 'connections'}
                </span>
              </div>
              <h1>{note.title}</h1>
              {lens}
            </header>
            {activeDraft ? (
              editor(
                activeDraft,
                setDraft,
                () => setDraft(undefined),
                async () => {
                  await onSave?.(activeDraft);
                  setDraft(undefined);
                },
                zh ? '保存' : 'Save'
              )
            ) : (
              <div className="starmap-insp-body" key={`${note.id}:${ai}`}>
                {ai ? (
                  <AiLens note={note} record={record} zh={zh} onStatus={onStatus} />
                ) : (
                  <>
                    <div className="starmap-markdown">
                      <ReactMarkdown
                        remarkPlugins={[remarkGfm, remarkWikiLinks]}
                        skipHtml
                        components={{
                          a: ({ node, href, children }) => {
                            const target = node?.properties['data-starmap-wiki'];
                            if (typeof target !== 'string') return <a href={href}>{children}</a>;
                            const linked = resolve(target);
                            return (
                              <button
                                type="button"
                                className="starmap-wiki"
                                disabled={!linked}
                                onClick={() => {
                                  if (linked) onSelect(linked.id);
                                }}
                              >
                                {children}
                              </button>
                            );
                          },
                        }}
                      >
                        {note.body}
                      </ReactMarkdown>
                    </div>
                    {(outgoing.length > 0 || incoming.length > 0 || sources.length > 0) && (
                      <section aria-label={zh ? '来源与关联' : 'Sources and connections'}>
                        <h2 className="starmap-insp-subheading">
                          {zh ? '来源与关联' : 'Sources and connections'}
                        </h2>
                        {sources.length > 0 && (
                          <div className="starmap-links">
                            {sources.map((source) => (
                              <span className="starmap-source" key={source}>
                                {source}
                              </span>
                            ))}
                          </div>
                        )}
                        {renderLinks(outgoing, zh ? '关联' : 'Connections')}
                        {renderLinks(incoming, zh ? '反向链接' : 'Backlinks')}
                      </section>
                    )}
                  </>
                )}
              </div>
            )}
            <footer className="starmap-actions">
              <button
                className="starmap-action"
                type="button"
                onClick={() => {
                  if (onSave) setDraft(note);
                  else onStatus(zh ? '当前无法编辑记忆' : 'Memory editing is unavailable');
                }}
              >
                {zh ? '编辑' : 'Edit'}
              </button>
              <button
                className="starmap-action"
                type="button"
                disabled={!onReferenceInChat}
                onClick={() =>
                  onReferenceInChat?.({
                    id: note.id,
                    title: note.title,
                    content: note.body,
                    category: note.category,
                  })
                }
              >
                {zh ? '在对话中引用' : 'Reference in Chat'}
              </button>
              {confirmDelete ? (
                <>
                  <button
                    className="starmap-action starmap-action-danger"
                    type="button"
                    onClick={() => {
                      setConfirmDelete(false);
                      setDeleting(true);
                      void onDelete?.(note).finally(() => setDeleting(false));
                    }}
                  >
                    {zh ? '确认删除' : 'Confirm delete'}
                  </button>
                  <button
                    className="starmap-action"
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                  >
                    {zh ? '取消' : 'Cancel'}
                  </button>
                </>
              ) : (
                <button
                  className="starmap-action starmap-action-danger"
                  type="button"
                  disabled={deleting}
                  onClick={() => {
                    if (onDelete) setConfirmDelete(true);
                    else onStatus(zh ? '当前无法删除记忆' : 'Memory deletion is unavailable');
                  }}
                >
                  {zh ? '删除' : 'Delete'}
                </button>
              )}
            </footer>
          </>
        ) : (
          <div className="starmap-insp-empty">
            <Network size={28} aria-hidden="true" />
            <strong>{zh ? '选择一个节点查看记忆' : 'Select a node to inspect its memory'}</strong>
            <p>
              {zh
                ? '点击星图节点，或从关联索引中选择。'
                : 'Click a node or select one from the connection index.'}
            </p>
          </div>
        )}
      </div>
    </aside>
  );
}
