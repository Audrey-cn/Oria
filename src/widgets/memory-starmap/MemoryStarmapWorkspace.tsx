import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  ChevronDown,
  FolderOpen,
  HelpCircle,
  Network,
  PanelRight,
  Plus,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { getActiveDreamMode } from '../../../electron/shared/desktop-preferences';
import {
  getCachedMemoryVaultList,
  invalidateMemoryVaultListCache,
} from '../../shared/lib/memoryVaultCache';
import { useAppStore } from '../../stores/useAppStore';
import { useFocusTrap } from '../../shared/hooks/useFocusTrap';
import { ExternalKnowledgeSources } from './ExternalKnowledgeSources';
import { dreamOutcome } from '../../shared/lib/dreamOutcome';
import type { DreamConsolidationResult, VaultOpenResult } from '../../types/electron-api-features';
import { MemoryStarmapGraph } from './MemoryStarmapGraph';
import { MemoryStarmapInspector, type MemoryStarmapReference } from './MemoryStarmapInspector';
import { RsiEvolutionPanel } from './RsiEvolutionPanel';
import {
  categories,
  categoryName,
  categoryOf,
  formatTime,
  linksOf,
  makeNoteResolver,
  noteTime,
  readListing,
  strings,
  type Note,
  type NoteCategory,
} from './starmapNotes';
import type { StarmapEdge } from './starmapLayout';
import './memory-starmap.css';

type MemoryAction = 'load' | 'save' | 'create' | 'delete' | 'folder' | 'consolidate';
type MemoryFailure = { cause: unknown; action: MemoryAction; retry: () => void };

const memoryFailureCopy: Record<MemoryAction, { zh: string; en: string }> = {
  load: { zh: '暂时无法加载记忆。', en: 'Could not load memories.' },
  save: { zh: '暂时无法保存记忆。', en: 'Could not save the memory.' },
  create: { zh: '暂时无法创建记忆。', en: 'Could not create the memory.' },
  delete: { zh: '暂时无法删除记忆。', en: 'Could not delete the memory.' },
  folder: { zh: '暂时无法打开记忆文件夹。', en: 'Could not open the memory folder.' },
  consolidate: { zh: '星图整理未完成。', en: 'Starmap consolidation could not finish.' },
};

function memoryErrorMessage(cause: unknown, action: MemoryAction, zh: boolean): string {
  const message = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : '';
  const copy = memoryFailureCopy[action][zh ? 'zh' : 'en'];
  if (/EACCES|EPERM|permission denied/i.test(message)) {
    return copy + (zh ? '请检查记忆文件夹的访问权限。' : ' Check access to the memory folder.');
  }
  if (/ENOSPC|disk full|no space left/i.test(message)) {
    return copy + (zh ? '请释放一些磁盘空间后重试。' : ' Free up some disk space and try again.');
  }
  return copy;
}

const TIP_KEY = 'oria.feature-hints.v1';
const DREAM_TIP_KEY = 'oria:starmap-dream-v2-nudge-dismissed';
// Keep at least 480px of canvas alongside the 380px inspector.
const SPLIT_VIEW_WIDTH = 860;
const allCategories = categories.map(({ id }) => id);
const blankListing = readListing(undefined);

type Vault = {
  runDream?: (language?: 'zh' | 'en') => Promise<unknown>;
  listSparks?: () => Promise<Array<{ linkedNodeIds?: string[]; dismissed?: boolean }>>;
  save?: (note: Partial<Note> & { body: string; userCreated?: boolean }) => Promise<unknown>;
  delete?: (id: string) => Promise<unknown>;
  openFolder?: () => Promise<VaultOpenResult>;
};

const bridge = () =>
  typeof window === 'undefined'
    ? undefined
    : (window.electronAPI as unknown as
        { memoryVault?: Vault; memory?: { list?: () => Promise<unknown> } } | undefined);

function dismissedTips(): string[] {
  try {
    return typeof window === 'undefined'
      ? []
      : strings(JSON.parse(window.localStorage.getItem(TIP_KEY) ?? '[]'));
  } catch {
    return [];
  }
}

const dreamTipDismissed = () => {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(DREAM_TIP_KEY) === '1';
  } catch {
    return false;
  }
};

export function MemoryStarmapWorkspace({
  language,
  profile,
  focusNodeId,
  onOpenDreamSettings,
  onReferenceInChat,
}: {
  language: string;
  profile?: string | null;
  focusNodeId?: string | null;
  onOpenDreamSettings?: () => void;
  onReferenceInChat?: (note: MemoryStarmapReference) => void;
}) {
  const zh = language.startsWith('zh');
  const [listing, setListing] = useState(blankListing);
  const [selectedId, select] = useState('');
  const [focus, setFocus] = useState<{ id: string } | null>(null);
  const [query, setQuery] = useState('');
  const [enabled, setEnabled] = useState<NoteCategory[]>(allCategories);
  const [sparkGroups, setSparkGroups] = useState<string[][]>([]);
  const [sparkOnly, setSparkOnly] = useState(false);
  const [previewNodeIds, setPreviewNodeIds] = useState<string[]>([]);
  const [local, setLocal] = useState(false);
  const [compact, setCompact] = useState(false);
  const [wideClosed, setWideClosed] = useState(false);
  const [showOverlay, setShowOverlay] = useState(false);
  const overlay = compact && showOverlay;
  const closed = compact ? !showOverlay : wideClosed;
  const detailsPanel = useFocusTrap<HTMLDivElement>(overlay);
  const [drawer, setDrawer] = useState(false);
  const [knowledgeOpen, setKnowledgeOpen] = useState(false);
  const knowledgePanel = useFocusTrap<HTMLDivElement>(knowledgeOpen);
  const knowledgeLabel = zh ? '外部知识库' : 'External knowledge';
  const [guideOpen, setGuideOpen] = useState(false);
  const [tipDismissed, setTipDismissed] = useState(() => dismissedTips().includes('starmap'));
  const [dreamNudgeDismissed, setDreamNudgeDismissed] = useState(dreamTipDismissed);
  const [failure, setFailure] = useState<MemoryFailure | null>(null);
  const [loadError, setLoadError] = useState<{ cause: unknown } | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [status, setStatus] = useState('');
  const [dreaming, setDreaming] = useState(false);
  const [rsiRevision, setRsiRevision] = useState(0);
  const search = useRef<HTMLInputElement>(null);
  const focusSearchOnDismiss = useRef(false);
  const root = useRef<HTMLElement>(null);
  const guide = useRef<HTMLDivElement>(null);
  const lastFocus = useRef<string | null>(null);
  const initialLoad = useRef(true);
  const loadVersion = useRef(0);
  const returning = useRef(false);

  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    // The sidebars can resize independently of the window. Ignore hidden shell frames.
    const measure = (width: number) => {
      if (width > 0) setCompact(width < SPLIT_VIEW_WIDTH);
    };
    measure(element.getBoundingClientRect().width);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => measure(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const inspector = root.current?.querySelector('.starmap-inspector');
    if (!inspector) return;
    const markSensitiveBody = () =>
      inspector.querySelector('.starmap-insp-body')?.setAttribute('data-sensitive', '');
    // The inspector replaces its body when switching between note, AI, and editor views.
    markSensitiveBody();
    const observer = new MutationObserver(markSensitiveBody);
    observer.observe(inspector, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  const { notes, edges: listedEdges, injections } = listing;
  const dreamMode = useAppStore((state) => getActiveDreamMode(state.settings));
  const dreamActionLabel =
    dreamMode === 'off'
      ? zh
        ? '整理星图'
        : 'Consolidate Starmap'
      : zh
        ? '整理星图与灵感碰撞'
        : 'Consolidate & spark ideas';

  const loadSparks = useCallback(async (vault: Vault | undefined, version: number) => {
    try {
      const sparks = await vault?.listSparks?.();
      if (version !== loadVersion.current) return;
      setSparkGroups(
        Array.isArray(sparks)
          ? sparks
              .filter(({ dismissed }) => !dismissed)
              .map(({ linkedNodeIds }) => strings(linkedNodeIds))
          : []
      );
    } catch {
      if (version === loadVersion.current) setSparkGroups([]);
    }
  }, []);

  const load = useCallback(async () => {
    const version = ++loadVersion.current;
    const api = bridge();
    try {
      let found = readListing(await getCachedMemoryVaultList());
      if (version !== loadVersion.current) return;
      if (!found.notes.length && api?.memory?.list) found = readListing(await api.memory.list());
      if (version !== loadVersion.current) return;
      const firstLoad = initialLoad.current;
      initialLoad.current = false;
      setListing(found);
      select((current) =>
        found.notes.some(({ id }) => id === current)
          ? current
          : firstLoad
            ? (found.notes[0]?.id ?? '')
            : ''
      );
      setLoadError(null);
    } catch (error) {
      if (version === loadVersion.current) {
        setLoadError({ cause: error });
      }
      return;
    } finally {
      if (version === loadVersion.current) setIsLoading(false);
    }

    void loadSparks(api?.memoryVault, version);
  }, [loadSparks]);
  useEffect(() => {
    void load();
    return () => {
      loadVersion.current += 1;
    };
  }, [load]);
  const retry = () => {
    setIsLoading(true);
    setLoadError(null);
    void load();
  };
  const visibleFailure =
    failure ?? (loadError && { cause: loadError.cause, action: 'load' as const, retry });
  useEffect(() => {
    if (!status) return;
    const timer = window.setTimeout(() => setStatus(''), 5000);
    return () => window.clearTimeout(timer);
  }, [status]);

  const selectNode = useCallback((id: string) => {
    setCreating(false);
    select(id);
    setFocus({ id });
    setShowOverlay(true);
  }, []);
  const clear = useCallback(() => {
    setCreating(false);
    select('');
    setFocus(null);
    setShowOverlay(false);
    setQuery('');
  }, []);
  useEffect(() => {
    if (!focusNodeId) {
      lastFocus.current = null;
      return;
    }
    if (lastFocus.current === focusNodeId || !notes.some(({ id }) => id === focusNodeId)) return;
    lastFocus.current = focusNodeId;
    setEnabled(allCategories);
    setQuery('');
    setSparkOnly(false);
    selectNode(focusNodeId);
  }, [focusNodeId, notes, selectNode]);

  useEffect(() => {
    // Wait until the canvas is interactive and the inspector has returned focus.
    if (!overlay && focusSearchOnDismiss.current) {
      focusSearchOnDismiss.current = false;
      search.current?.focus();
    }
  }, [overlay]);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (knowledgeOpen) {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          setKnowledgeOpen(false);
        }
        return;
      }
      if (overlay && event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setShowOverlay(false);
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        event.stopPropagation();
        if (overlay) {
          focusSearchOnDismiss.current = true;
          setShowOverlay(false);
        } else search.current?.focus();
        return;
      }
      if (
        returning.current ||
        event.key !== 'Escape' ||
        root.current?.querySelector(
          '[data-starmap-rsi] [aria-haspopup="dialog"][aria-expanded="true"]'
        )
      )
        return;
      if (guideOpen || query || selectedId || creating) {
        event.preventDefault();
        event.stopPropagation();
        if (guideOpen) setGuideOpen(false);
        else if (creating) setCreating(false);
        else clear();
      }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [clear, creating, guideOpen, knowledgeOpen, overlay, query, selectedId]);

  useEffect(() => {
    if (!guideOpen) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !guide.current?.contains(event.target))
        setGuideOpen(false);
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [guideOpen]);

  const resolve = useMemo(() => makeNoteResolver(notes), [notes]);
  const noteMap = useMemo(() => new Map(notes.map((note) => [note.id, note])), [notes]);
  const sparkNodeIds = useMemo(() => new Set(sparkGroups.flat()), [sparkGroups]);
  const filtered = useMemo(
    () =>
      notes.filter(
        (note) => enabled.includes(categoryOf(note)) && (!sparkOnly || sparkNodeIds.has(note.id))
      ),
    [notes, enabled, sparkOnly, sparkNodeIds]
  );
  const filteredIds = useMemo(() => new Set(filtered.map(({ id }) => id)), [filtered]);
  const keyword = query.trim().toLocaleLowerCase();
  const visible = useMemo(
    () =>
      filtered
        .filter(
          ({ title, body, tags }) =>
            !keyword ||
            title.toLocaleLowerCase().includes(keyword) ||
            body.toLocaleLowerCase().includes(keyword) ||
            strings(tags).some((tag) => tag.toLocaleLowerCase().includes(keyword))
        )
        .sort((a, b) => noteTime(b) - noteTime(a)),
    [filtered, keyword]
  );
  const matchingIds = useMemo(
    () => (keyword ? new Set(visible.map(({ id }) => id)) : undefined),
    [keyword, visible]
  );
  const directed = useMemo(() => {
    if (listedEdges) return listedEdges;
    const result: StarmapEdge[] = [];
    for (const note of notes) {
      for (const link of linksOf(note)) {
        const target = resolve(link);
        if (target && target.id !== note.id) result.push({ source: note.id, target: target.id });
      }
      for (const link of strings(note.backlinks)) {
        const source = resolve(link);
        if (source && source.id !== note.id) result.push({ source: source.id, target: note.id });
      }
    }
    return result;
  }, [listedEdges, notes, resolve]);
  const edges = useMemo(() => {
    const pairs = new Map<string, StarmapEdge>();
    for (const edge of directed) {
      if (!filteredIds.has(edge.source) || !filteredIds.has(edge.target)) continue;
      pairs.set(JSON.stringify([edge.source, edge.target].sort()), edge);
    }
    return [...pairs.values()];
  }, [directed, filteredIds]);

  const linkedById = useMemo(() => {
    const result = new Map<string, { incoming: Set<Note>; outgoing: Set<Note> }>();
    for (const note of notes) result.set(note.id, { incoming: new Set(), outgoing: new Set() });
    for (const { source, target } of directed) {
      const from = noteMap.get(source);
      const to = noteMap.get(target);
      if (!from || !to) continue;
      result.get(source)?.outgoing.add(to);
      result.get(target)?.incoming.add(from);
    }
    return result;
  }, [directed, notes, noteMap]);
  const selected = noteMap.get(selectedId);
  const selectedLinks = linkedById.get(selectedId);
  const counts = useMemo(() => {
    const map = new Map<NoteCategory, number>();
    for (const note of notes) {
      const id = categoryOf(note);
      map.set(id, (map.get(id) ?? 0) + 1);
    }
    return map;
  }, [notes]);

  const follow = (id: string) => {
    if (!filteredIds.has(id)) {
      setSparkOnly(false);
      const target = noteMap.get(id);
      if (target) {
        const category = categoryOf(target);
        setEnabled((old) => (old.includes(category) ? old : [...old, category]));
      }
    }
    if (matchingIds && !matchingIds.has(id)) setQuery('');
    selectNode(id);
  };

  const vault = bridge()?.memoryVault;
  const startCreating = () => {
    setCreating(true);
    setShowOverlay(true);
    if (!compact) setWideClosed(false);
  };
  const reportFailure = (
    cause: unknown,
    action: MemoryAction,
    retryAction: () => Promise<void>
  ) => {
    setFailure({ cause, action, retry: () => void retryAction().catch(() => undefined) });
  };
  const save = vault?.save
    ? async (note: Note) => {
        setFailure(null);
        try {
          await vault.save!({ ...note, category: categoryOf(note), userCreated: true });
          invalidateMemoryVaultListCache();
          await load();
          setStatus(zh ? '已保存记忆' : 'Memory saved');
        } catch (error) {
          reportFailure(error, 'save', () => save!(note));
          throw error;
        }
      }
    : undefined;
  const remove = vault?.delete
    ? async (note: Note) => {
        setFailure(null);
        try {
          const result = await vault.delete!(note.id);
          if (result && typeof result === 'object' && 'ok' in result && !result.ok) {
            throw new Error('Memory removal failed');
          }
          invalidateMemoryVaultListCache();
          await load();
          setStatus(zh ? '已删除记忆' : 'Memory deleted');
        } catch (error) {
          reportFailure(error, 'delete', () => remove!(note));
        }
      }
    : undefined;
  const create = vault?.save
    ? async (note: Note) => {
        setFailure(null);
        try {
          await vault.save!({
            title: note.title,
            category: categoryOf(note),
            body: note.body,
            userCreated: true,
          });
          invalidateMemoryVaultListCache();
          await load();
          setCreating(false);
          setShowOverlay(false);
          setStatus(zh ? '已创建记忆' : 'Memory created');
        } catch (error) {
          reportFailure(error, 'create', () => create!(note));
          throw error;
        }
      }
    : undefined;

  const openFolder = async () => {
    setFailure(null);
    try {
      const result = await vault?.openFolder?.();
      if (result?.ok === false) reportFailure(result.error, 'folder', openFolder);
    } catch (error) {
      reportFailure(error, 'folder', openFolder);
    }
  };

  const runDream = async () => {
    if (!vault?.runDream || dreaming) return;
    setDreaming(true);
    setStatus('');
    setFailure(null);
    try {
      const data = ((await vault.runDream(zh ? 'zh' : 'en')) ??
        {}) as Partial<DreamConsolidationResult> & Record<string, unknown>;
      if (data.ok === false) throw new Error(zh ? '整理未完成' : 'Consolidation did not complete');
      invalidateMemoryVaultListCache();
      await load();
      setRsiRevision((revision) => revision + 1);
      const count = (value: unknown) =>
        Array.isArray(value) ? value.length : typeof value === 'number' ? value : 0;
      const links = count(
        data.newLinksAdded ?? data.linksAdded ?? data.linksCreated ?? data.newLinks
      );
      const sparks = count(data.sparksCreated ?? data.sparksGenerated ?? data.sparks);
      const summary = zh
        ? `已重建索引 · 补全 ${links} 条关联`
        : `Index rebuilt · ${links} links added`;
      const outcome = data.runStatus
        ? dreamOutcome(data.runStatus, zh)
        : data.generationError
          ? zh
            ? '灵感生成未完成，请重试'
            : 'Idea generation failed. Try again.'
          : zh
            ? `产出 ${sparks} 条灵感`
            : `${sparks} ideas sparked`;
      setStatus(`${summary} · ${outcome}`);
    } catch (error) {
      reportFailure(error, 'consolidate', runDream);
    } finally {
      setDreaming(false);
    }
  };

  const dismissTip = () => {
    setTipDismissed(true);
    setDreamNudgeDismissed(true);
    try {
      if (showDreamNudge) window.localStorage.setItem(DREAM_TIP_KEY, '1');
      window.localStorage.setItem(
        TIP_KEY,
        JSON.stringify([...new Set([...dismissedTips(), 'starmap'])])
      );
    } catch {
      // Keep dismissal for this view when local storage fails.
    }
  };

  const returnToChat = () => {
    returning.current = true;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    returning.current = false;
  };
  const toggleDetails = () => {
    if (compact) setShowOverlay(closed);
    else {
      setWideClosed(!closed);
      setShowOverlay(false);
    }
  };
  const toggleInspector = closed
    ? zh
      ? '展开右侧详情栏'
      : 'Show details panel'
    : zh
      ? '收起右侧详情栏'
      : 'Hide details panel';
  const showDreamNudge =
    notes.length >= 8 && dreamMode === 'off' && !dreamNudgeDismissed && !!onOpenDreamSettings;

  const feedback = visibleFailure ? (
    <div className="starmap-status starmap-hud-surface">
      <span role="alert">
        {memoryErrorMessage(visibleFailure.cause, visibleFailure.action, zh)}
      </span>
      <button type="button" onClick={visibleFailure.retry}>
        {zh ? '重试' : 'Retry'}
      </button>
      <button
        type="button"
        aria-label={zh ? '关闭消息' : 'Dismiss message'}
        onClick={() => {
          if (failure) setFailure(null);
          else setLoadError(null);
        }}
      >
        <X size={14} aria-hidden="true" />
      </button>
    </div>
  ) : status ? (
    <p role="status" className="starmap-status starmap-hud-surface">
      {status}
    </p>
  ) : null;

  return (
    <section
      ref={root}
      data-memory-starmap-workspace
      aria-label={zh ? '记忆星图' : 'Memory Starmap'}
    >
      <div className="starmap-canvas" inert={overlay}>
        <MemoryStarmapGraph
          zh={zh}
          notes={filtered}
          edges={edges}
          matches={matchingIds}
          selected={selectedId}
          local={local}
          focus={focus}
          previewNodes={previewNodeIds}
          onSelect={follow}
          onClear={clear}
        />
        {isLoading && (
          <div className="starmap-loading" role="status" aria-live="polite">
            <div className="starmap-skeleton" aria-hidden="true">
              <i />
              <i />
              <i />
            </div>
            <p>{zh ? '正在加载本地记忆…' : 'Loading local memories…'}</p>
          </div>
        )}
        {!isLoading && !loadError && listing !== blankListing && notes.length === 0 && (
          <div className="starmap-empty">
            <Network size={44} aria-hidden="true" />
            <strong>{zh ? '记忆星图尚未点亮' : 'Your Memory Starmap is empty'}</strong>
            <p>
              {zh
                ? 'Oria 会自动将高价值偏好、项目决策与验证过的产物沉淀为本地记忆。'
                : 'Oria saves durable preferences, project decisions, and verified artifacts as local memories.'}
            </p>
            <div className="starmap-edit-controls">
              <button
                className="starmap-action"
                type="button"
                disabled={!vault?.save}
                onClick={startCreating}
              >
                <Plus size={14} aria-hidden="true" />
                {zh ? '新建记忆' : 'New memory'}
              </button>
              <button className="starmap-action" type="button" onClick={returnToChat}>
                {zh ? '去对话提炼' : 'Refine in Chat'}
              </button>
            </div>
          </div>
        )}
        <div className="starmap-hud-left">
          <label className="starmap-search starmap-hud-surface">
            <Search size={15} aria-hidden="true" />
            <input
              ref={search}
              value={query}
              aria-keyshortcuts="Meta+k Control+k"
              aria-label={zh ? '搜索记忆' : 'Search memories'}
              placeholder={zh ? '搜索记忆…' : 'Search memories…'}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && visible[0]) {
                  event.preventDefault();
                  follow(visible[0].id);
                }
              }}
            />
            <kbd>⌘K</kbd>
          </label>
          <div className="starmap-filters starmap-hud-surface">
            <div role="group" aria-label={zh ? '记忆类型' : 'Memory types'}>
              <button
                type="button"
                aria-pressed={enabled.length === allCategories.length}
                onClick={() => {
                  setEnabled(allCategories);
                  setSparkOnly(false);
                }}
              >
                {zh ? '全部' : 'All'}
              </button>
              {categories.map(({ id, en, zh: cn }) => (
                <button
                  type="button"
                  key={id}
                  aria-pressed={enabled.includes(id)}
                  onClick={() =>
                    setEnabled((old) =>
                      old.includes(id) ? old.filter((value) => value !== id) : [...old, id]
                    )
                  }
                >
                  <span className="starmap-type-dot" data-kind={id} aria-hidden="true" />
                  {zh ? cn : en}
                  <span className="starmap-filter-count">{counts.get(id) ?? 0}</span>
                </button>
              ))}
            </div>
            <div
              className="starmap-segment starmap-scope"
              role="group"
              aria-label={zh ? '图谱范围' : 'Graph scope'}
            >
              <button type="button" aria-pressed={!local} onClick={() => setLocal(false)}>
                {zh ? '全局' : 'Global'}
              </button>
              <button type="button" aria-pressed={local} onClick={() => setLocal(true)}>
                {zh ? '局部' : 'Local'}
              </button>
            </div>
          </div>
          {sparkNodeIds.size > 0 && (
            <button
              type="button"
              data-starmap-spark-filter
              aria-pressed={sparkOnly}
              className="starmap-spark-filter starmap-hud-surface"
              onPointerEnter={() => setPreviewNodeIds(sparkGroups[0] ?? [])}
              onPointerLeave={() => setPreviewNodeIds([])}
              onClick={() => setSparkOnly((old) => !old)}
            >
              {zh ? `✨ 灵感关联 (${sparkNodeIds.size})` : `✨ Spark-linked (${sparkNodeIds.size})`}
            </button>
          )}
        </div>
        <div className="starmap-hud-right">
          <button
            type="button"
            className="starmap-action starmap-hud-surface"
            aria-label={zh ? '新建记忆' : 'New memory'}
            title={zh ? '新建记忆' : 'New memory'}
            disabled={!vault?.save}
            onClick={startCreating}
          >
            <Plus size={14} aria-hidden="true" />
            <span className="starmap-hud-label">{zh ? '新建记忆' : 'New memory'}</span>
          </button>
          <button
            type="button"
            className="starmap-action starmap-hud-surface"
            aria-label={dreamActionLabel}
            title={dreamActionLabel}
            disabled={!vault?.runDream || dreaming}
            aria-busy={dreaming}
            onClick={() => void runDream()}
          >
            <Sparkles size={14} aria-hidden="true" />
            <span className="starmap-hud-label">{dreamActionLabel}</span>
          </button>
          <button
            type="button"
            className="starmap-icon-button starmap-hud-surface"
            aria-label={zh ? '打开记忆文件夹' : 'Open memory folder'}
            title={zh ? '打开记忆文件夹' : 'Open memory folder'}
            disabled={!vault?.openFolder}
            onClick={() => void openFolder()}
          >
            <FolderOpen size={16} aria-hidden="true" />
          </button>
          {profile !== undefined && (
            <button
              type="button"
              className="starmap-action starmap-hud-surface"
              aria-label={knowledgeLabel}
              aria-haspopup="dialog"
              aria-expanded={knowledgeOpen}
              title={knowledgeLabel}
              onClick={() => setKnowledgeOpen(true)}
            >
              <BookOpen size={15} strokeWidth={1.75} aria-hidden="true" />
              <span className="starmap-hud-label">{knowledgeLabel}</span>
            </button>
          )}
          <div data-starmap-rsi>
            <RsiEvolutionPanel zh={zh} refreshKey={rsiRevision} onDecision={setStatus} />
          </div>
          <div ref={guide} className="starmap-guide-anchor">
            <button
              type="button"
              className="starmap-icon-button starmap-hud-surface"
              aria-label={zh ? '记忆沉淀说明' : 'How memories are distilled'}
              aria-expanded={guideOpen}
              onClick={() => setGuideOpen((old) => !old)}
            >
              <HelpCircle size={16} aria-hidden="true" />
            </button>
            {guideOpen && (
              <div
                className="starmap-help starmap-hud-surface"
                role="dialog"
                aria-label={zh ? '记忆沉淀说明' : 'How memories are distilled'}
              >
                <h2>{zh ? '操作记忆星图' : 'Navigate the Starmap'}</h2>
                <p>
                  {zh
                    ? '拖动画布平移，滚轮或双指缩放。点击节点查看详情，局部模式保留两跳关联。按 Esc 清除焦点。'
                    : 'Drag to pan and scroll or pinch to zoom. Click a node to inspect it. Local view keeps two hops. Press Esc to clear the focus.'}
                </p>
                <p>
                  {zh
                    ? '在 AI 视图核对最近一次注入。Dream 会重建索引和补全关联。'
                    : 'Check the latest injection in AI view. Dream rebuilds the index and links related memories.'}
                </p>
              </div>
            )}
          </div>
          <button
            type="button"
            className="starmap-icon-button starmap-hud-surface"
            aria-label={toggleInspector}
            title={toggleInspector}
            aria-expanded={!closed}
            onClick={toggleDetails}
          >
            <PanelRight size={16} aria-hidden="true" />
          </button>
        </div>
        {(!tipDismissed || showDreamNudge) && (
          <div
            className="starmap-tip starmap-hud-surface"
            role="note"
            data-feature-first-use-hint="starmap"
          >
            {!tipDismissed && (
              <>
                <span>
                  {zh
                    ? '记忆星图已开启 · AI 会在对话中自动引用相关记忆'
                    : 'Memory Starmap is on. AI can recall memories in chat.'}
                </span>
                <button
                  type="button"
                  aria-label={zh ? '关闭提示' : 'Dismiss tip'}
                  onClick={dismissTip}
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </>
            )}
            {showDreamNudge && (
              <button
                className="starmap-action"
                type="button"
                onClick={() => {
                  setDreamNudgeDismissed(true);
                  try {
                    window.localStorage.setItem(DREAM_TIP_KEY, '1');
                  } catch {
                    /* Optional preference. */
                  }
                  onOpenDreamSettings?.();
                }}
              >
                {zh ? '在设置中开启夜间灵感' : 'Enable Nightly Dream ideas in Settings'}
              </button>
            )}
          </div>
        )}
        <div className="starmap-drawer starmap-hud-surface" data-open={drawer}>
          <button
            type="button"
            className="starmap-drawer-handle"
            aria-expanded={drawer}
            onClick={() => setDrawer((old) => !old)}
          >
            <strong>{zh ? '关联索引' : 'Connection index'}</strong>
            <span>
              {visible.length} {zh ? '个节点' : 'nodes'}
            </span>
            <ChevronDown size={15} aria-hidden="true" />
          </button>
          <div className="starmap-drawer-list" inert={!drawer} aria-hidden={!drawer}>
            <ul>
              {visible.map((note) => {
                const { id, title } = note;
                const links = linkedById.get(id);
                const degree = new Set([...(links?.outgoing ?? []), ...(links?.incoming ?? [])])
                  .size;
                return (
                  <li key={id}>
                    <button
                      type="button"
                      className="starmap-row"
                      aria-pressed={selectedId === id}
                      aria-label={`${title} · ${categoryName(note, zh)} · ${degree} ${zh ? '条关联' : 'connections'}`}
                      onClick={() => follow(id)}
                    >
                      <span
                        className="starmap-type-dot"
                        data-kind={categoryOf(note)}
                        aria-hidden="true"
                      />
                      <span className="starmap-row-title">{title}</span>
                      <span>{categoryName(note, zh)}</span>
                      <span>{formatTime(noteTime(note), zh)}</span>
                      <span>{degree}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
            {!visible.length && <p>{zh ? '没有匹配的节点' : 'No matching nodes'}</p>}
          </div>
        </div>
        {!overlay && feedback}
      </div>
      <div
        className="starmap-detail-layer"
        ref={detailsPanel}
        role={overlay ? 'dialog' : undefined}
        aria-modal={overlay || undefined}
        aria-label={overlay ? (zh ? '记忆检查器' : 'Memory inspector') : undefined}
        onMouseDown={(event) => {
          if (overlay && event.target === event.currentTarget) setShowOverlay(false);
        }}
      >
        <MemoryStarmapInspector
          zh={zh}
          closed={closed}
          note={selected}
          creating={creating}
          onCancelCreate={() => {
            setCreating(false);
            setShowOverlay(false);
          }}
          onCreate={create}
          onReferenceInChat={onReferenceInChat}
          record={Object.hasOwn(injections, selectedId) ? injections[selectedId] : undefined}
          outgoing={[...(selectedLinks?.outgoing ?? [])]}
          incoming={[...(selectedLinks?.incoming ?? [])]}
          resolve={resolve}
          onSelect={follow}
          onStatus={setStatus}
          onSave={save}
          onDelete={remove}
        />
        {overlay && (
          <>
            <button
              type="button"
              aria-label={toggleInspector}
              className="starmap-icon-button starmap-dismiss"
              onClick={toggleDetails}
            >
              <X size={16} aria-hidden="true" />
            </button>
            {feedback}
          </>
        )}
      </div>
      {knowledgeOpen && profile !== undefined && (
        <div
          className="absolute inset-0 z-20 grid place-items-center bg-black/20 p-4"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setKnowledgeOpen(false);
          }}
        >
          <div
            ref={knowledgePanel}
            role="dialog"
            aria-modal="true"
            aria-label={knowledgeLabel}
            className="starmap-hud-surface max-h-full w-full max-w-2xl overflow-auto p-4"
          >
            <button
              type="button"
              className="starmap-icon-button ml-auto"
              aria-label={zh ? '关闭外部知识库' : 'Close external knowledge'}
              onClick={() => setKnowledgeOpen(false)}
            >
              <X size={16} aria-hidden="true" />
            </button>
            <ExternalKnowledgeSources profile={profile} language={language} />
          </div>
        </div>
      )}
    </section>
  );
}
