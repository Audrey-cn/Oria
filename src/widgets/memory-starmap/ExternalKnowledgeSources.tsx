import { useCallback, useEffect, useRef, useState } from 'react';
import { BookOpen, FolderPlus, RefreshCw } from 'lucide-react';
import Toggle from '../../shared/ui/Toggle';
import type {
  KnowledgeNote,
  KnowledgePreview,
  KnowledgeSearch,
  KnowledgeSource,
  KnowledgeSourcesApi,
} from '../../types/knowledge-sources';

type Props = { language: string; profile: string | null };

const control =
  'inline-flex min-h-[var(--oria-card-action-height)] items-center justify-center gap-1.5 rounded-[var(--oria-card-radius-control)] px-2 text-xs disabled:opacity-50';
const action = control + ' text-text-primary hover:bg-control-hover';
const primary = control + ' bg-accent text-accent-fg hover:bg-accent-hover';
const field =
  'min-w-0 flex-1 rounded-[var(--oria-card-radius-inner)] border border-border bg-control px-2 py-1.5 text-sm text-text-primary';
const row = 'flex flex-wrap items-center gap-2';
const section = 'grid min-w-0 gap-2 border-t border-border pt-3';

export function ExternalKnowledgeSources(props: Props) {
  const api = typeof window === 'undefined' ? undefined : window.electronAPI?.knowledgeSources;
  if (!api)
    return (
      <p className="text-xs text-text-secondary">
        {props.language.startsWith('zh')
          ? '请在 Oria 桌面端连接本地知识库。'
          : 'Open Oria desktop to connect local folders.'}
      </p>
    );
  // Drop note text, drafts and outstanding selection tokens on every partner switch.
  return <ProfileSources key={JSON.stringify(props.profile)} {...props} api={api} />;
}

function ProfileSources({ language, profile, api }: Props & { api: KnowledgeSourcesApi }) {
  const zh = language.startsWith('zh');
  const [sources, setSources] = useState<KnowledgeSource[]>([]);
  const [selected, setSelected] = useState('');
  const [preview, setPreview] = useState<KnowledgePreview | null>(null);
  const [canCreate, setCanCreate] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const listId = useRef<symbol | null>(null);

  const reload = useCallback(async () => {
    const version = Symbol();
    listId.current = version;
    try {
      const next = await api.list(profile);
      if (version !== listId.current) return;
      setSources(next);
      setFailed(false);
      setRevision((v) => v + 1);
      setSelected((old) => (next.some((item) => item.id === old) ? old : ''));
    } catch {
      if (version === listId.current) setFailed(true);
    }
  }, [api, profile]);

  useEffect(() => {
    void reload();
    const off = api.onChanged((changed) => {
      if (changed === profile) void reload();
    });
    return () => {
      listId.current = null;
      off();
    };
  }, [profile, api, reload]);

  useEffect(() => {
    if (!preview) return;
    return () => {
      // Explicit cancellation, changing partners, or closing the panel revokes the
      // draft. A disconnected renderer also loses the short-lived grant on expiry.
      void api.discard(preview.token).catch(() => undefined);
    };
  }, [preview, api]);

  async function perform(operation: () => Promise<void>, message: string) {
    setPending(true);
    setError('');
    try {
      await operation();
    } catch {
      setError(message);
    } finally {
      setPending(false);
    }
  }

  function choose() {
    void perform(
      async () => {
        const chosen = await api.preview(profile);
        if (!chosen) return;
        setPreview(chosen);
        setCanCreate(false);
      },
      zh
        ? '请选择可读取的独立文件夹，避开 Oria 数据目录、记忆库和符号链接。'
        : 'Choose a readable folder separate from Oria data and memory. Avoid symbolic links.'
    );
  }

  function attach(draft: KnowledgePreview) {
    void perform(
      async () => {
        const added = await api.attach(profile, draft.token, canCreate);
        setPreview(null);
        setSelected(added.id);
        await reload();
      },
      zh
        ? '无法连接。请检查文件夹权限并重新选择。'
        : 'Check folder permissions and choose the folder again.'
    );
  }

  const duplicate = preview && sources.some((source) => source.root === preview.root);
  const title = zh ? '外部知识库' : 'External knowledge';
  return (
    <section
      data-sensitive=""
      data-external-knowledge=""
      aria-label={title}
      className="grid min-w-0 gap-3 text-xs text-text-secondary"
    >
      <div className={row}>
        <BookOpen size={16} strokeWidth={1.75} aria-hidden="true" />
        <h3 className="text-sm font-medium text-text-primary">{title}</h3>
        <span className="min-w-0 flex-1 truncate">
          {profile ?? (zh ? '默认伙伴' : 'Default partner')}
        </span>
        <button
          type="button"
          className={action}
          disabled={pending}
          onClick={() => void reload()}
          aria-label={zh ? '刷新知识库' : 'Refresh folders'}
        >
          <RefreshCw size={14} strokeWidth={1.75} aria-hidden="true" />
        </button>
        <button type="button" disabled={pending || failed} className={action} onClick={choose}>
          <FolderPlus size={14} strokeWidth={1.75} aria-hidden="true" />
          {zh ? '选择文件夹' : 'Choose folder'}
        </button>
      </div>
      <p className="leading-relaxed">
        {zh
          ? '连接 Obsidian 仓库或 Markdown 文件夹，默认只读。仅在当前伙伴下可见，笔记不会自动写入记忆或发送给模型。'
          : 'Browse an Obsidian vault or Markdown folder here. Read-only by default, scoped to this partner. Notes stay out of memory and model prompts.'}
      </p>
      {failed && (
        <p role="alert">
          {zh
            ? '无法加载知识库。请检查伙伴是否可用，然后刷新。'
            : 'Check that this partner is available, then refresh.'}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {pending && <p role="status">{zh ? '正在处理…' : 'Working…'}</p>}
      {preview && (
        <div className="grid gap-2 rounded-[var(--oria-card-radius)] border border-border bg-surface-card p-[var(--oria-card-padding)]">
          <strong className="break-all text-sm font-medium text-text-primary">
            {preview.root}
          </strong>
          <div>
            {zh
              ? '找到 ' + preview.count + ' 篇 Markdown 笔记'
              : preview.count + ' Markdown notes found'}
            {preview.partial && (zh ? '（部分结果）' : ' (partial)')}
          </div>
          {duplicate ? (
            <p>{zh ? '此文件夹已连接。' : 'This folder is already connected.'}</p>
          ) : (
            <>
              <Toggle
                checked={canCreate}
                onChange={setCanCreate}
                disabled={pending}
                label={zh ? '允许在根目录新建笔记' : 'Allow new notes in the top folder'}
              />
              <p>
                {zh
                  ? '只读取 1 MiB 以内的 .md 文件，跳过隐藏目录和符号链接。已有文件不会被修改或删除。'
                  : 'Reads .md files up to 1 MiB. Hidden items and symlinks are skipped. Existing files are never edited or deleted.'}
              </p>
            </>
          )}
          <div className={row}>
            <button
              type="button"
              disabled={pending}
              className={action}
              onClick={() => {
                setPreview(null);
                setError('');
              }}
            >
              {zh ? '取消' : 'Cancel'}
            </button>
            {!duplicate && (
              <button
                type="button"
                disabled={pending || failed}
                className={primary}
                onClick={() => attach(preview)}
              >
                {canCreate
                  ? zh
                    ? '连接并允许新建'
                    : 'Connect and allow creation'
                  : zh
                    ? '只读连接'
                    : 'Connect read-only'}
              </button>
            )}
          </div>
        </div>
      )}
      {sources.map((source) => (
        <div key={source.id} className={section}>
          <div className={row}>
            <button
              type="button"
              className="min-w-0 flex-1 break-all text-left text-sm font-medium text-text-primary hover:underline"
              aria-expanded={selected === source.id && !failed}
              disabled={failed}
              onClick={() => setSelected(selected === source.id ? '' : source.id)}
            >
              {source.root}
            </button>
            <span>
              {source.canCreate ? (zh ? '可新建' : 'Can create') : zh ? '只读' : 'Read-only'}
            </span>
            <button
              type="button"
              className={action}
              disabled={pending || failed}
              title={zh ? '仅解除连接，保留文件' : 'Disconnect and keep all files'}
              onClick={() =>
                void perform(
                  async () => {
                    await api.detach(profile, source.id);
                    setSelected((old) => (old === source.id ? '' : old));
                    await reload();
                  },
                  zh ? '无法断开，请刷新后重试。' : 'Could not disconnect. Refresh and try again.'
                )
              }
            >
              {zh ? '断开' : 'Disconnect'}
            </button>
          </div>
          {selected === source.id && !failed && (
            <BrowseFolder api={api} profile={profile} source={source} zh={zh} revision={revision} />
          )}
        </div>
      ))}
    </section>
  );
}

function BrowseFolder({
  api,
  profile,
  source,
  zh,
  revision,
}: {
  api: KnowledgeSourcesApi;
  profile: string | null;
  source: KnowledgeSource;
  zh: boolean;
  revision: number;
}) {
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState({ query: '' });
  const [result, setResult] = useState<KnowledgeSearch | null>(null);
  const [path, setPath] = useState('');
  const [note, setNote] = useState<KnowledgeNote | null>(null);
  const [failed, setFailed] = useState(false);
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);

  useEffect(() => {
    let active = true;
    setFailed(false);
    setNote(null);
    setResult(null);
    if (path) {
      void api.read(profile, source.id, path).then(
        (item) => active && setNote(item),
        () => active && setFailed(true)
      );
    } else {
      void api.search(profile, source.id, search.query).then(
        (items) => active && setResult(items),
        () => active && setFailed(true)
      );
    }
    return () => {
      active = false;
    };
  }, [api, path, profile, revision, search, source.id]);

  async function create() {
    setSaving(true);
    setSaveError(false);
    try {
      const created = await api.create(profile, source.id, title, text);
      setCreating(false);
      setTitle('');
      setText('');
      setPath(created);
    } catch {
      setSaveError(true);
    } finally {
      setSaving(false);
    }
  }

  if (creating)
    return (
      <>
        <input
          className={field}
          value={title}
          disabled={saving}
          maxLength={200}
          aria-label={zh ? '笔记名称' : 'Note name'}
          placeholder={zh ? '笔记名称' : 'Note name'}
          onChange={(event) => setTitle(event.target.value)}
        />
        <textarea
          className={field}
          value={text}
          disabled={saving}
          rows={7}
          aria-label={zh ? '笔记正文' : 'Note text'}
          placeholder="Markdown"
          onChange={(event) => setText(event.target.value)}
        />
        {saveError && (
          <p role="alert">
            {zh
              ? '未能新建。请使用未占用的文件名，避开 index.md，检查写入权限和 1 MiB 大小限制。'
              : 'Use an unused filename other than index.md. Check write permissions and the 1 MiB limit.'}
          </p>
        )}
        <div className={row}>
          <button
            type="button"
            className={action}
            disabled={saving}
            onClick={() => {
              setCreating(false);
              setSaveError(false);
            }}
          >
            {zh ? '取消' : 'Cancel'}
          </button>
          <button
            type="button"
            className={primary}
            disabled={saving || !text.trim() || !title.trim()}
            onClick={() => void create()}
          >
            {zh ? '保存为新文件' : 'Save as new file'}
          </button>
        </div>
      </>
    );

  return (
    <>
      {path ? (
        <div className={row}>
          <button type="button" className={action} onClick={() => setPath('')}>
            {zh ? '返回列表' : 'Back to notes'}
          </button>
          <strong className="break-all">{path}</strong>
        </div>
      ) : (
        <form
          className={row}
          onSubmit={(event) => {
            event.preventDefault();
            setSearch({ query });
          }}
        >
          <input
            className={field}
            type="search"
            value={query}
            maxLength={256}
            placeholder={zh ? '搜索笔记名称或正文' : 'Search names or contents'}
            aria-label={zh ? '搜索外部笔记' : 'Search external notes'}
            onChange={(event) => setQuery(event.target.value)}
          />
          <button type="submit" className={action}>
            {zh ? '搜索' : 'Search'}
          </button>
          {source.canCreate && (
            <button type="button" className={action} onClick={() => setCreating(true)}>
              {zh ? '新建笔记' : 'New note'}
            </button>
          )}
        </form>
      )}
      {failed ? (
        <p role="alert">
          {zh
            ? '无法读取。请恢复原文件夹或访问权限后刷新，也可断开并重新选择。'
            : 'Restore the original folder or permissions and refresh, or disconnect and choose it again.'}
        </p>
      ) : (
        !result && !note && <p role="status">{zh ? '正在读取…' : 'Loading…'}</p>
      )}
      {result && (
        <>
          <div className="grid max-h-64 gap-1 overflow-auto">
            {result.paths.map((item) => (
              <button
                key={item}
                type="button"
                className={action + ' justify-start break-all text-left'}
                onClick={() => setPath(item)}
              >
                {item}
              </button>
            ))}
          </div>
          {!result.paths.length && <p>{zh ? '没有匹配的笔记。' : 'No matching notes.'}</p>}
          {result.partial && (
            <p>
              {zh
                ? '仅显示部分结果。部分文件不可读或超出上限，请缩小搜索范围。'
                : 'Partial results. Some files were unavailable or a scan limit was reached. Narrow your search.'}
            </p>
          )}
        </>
      )}
      {note && (
        <>
          <pre className="max-h-[45vh] select-text overflow-auto whitespace-pre-wrap break-words rounded-[var(--oria-card-radius-inner)] bg-control p-3 font-sans text-sm leading-relaxed text-text-primary">
            {note.text}
          </pre>
          {!!note.links.length && (
            <div className={row}>
              <span>{zh ? '关联笔记' : 'Linked notes'}</span>
              {note.links.map((item) => (
                <button
                  key={item}
                  type="button"
                  className={action + ' break-all underline'}
                  onClick={() => setPath(item)}
                >
                  {item}
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </>
  );
}
