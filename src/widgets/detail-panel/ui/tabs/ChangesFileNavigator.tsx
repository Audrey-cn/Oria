import { useMemo, useState } from 'react';
import { FileDiff, Folder, Search } from 'lucide-react';
import type { AppSettings } from '../../../../types';
import type { ChangeKind, ChangedFileItem } from './changes-parsers';
import { buildFileTree, type TreeNode } from './changes-tree';
import { ChangeFileRow, TreeNodeView, type ChangesFileActions } from './TreeNodeView';
import type { ChangesTabCopy } from './changes-types';

interface ChangesFileNavigatorProps extends ChangesFileActions {
  changedFiles: ChangedFileItem[];
  selectedChangeFile?: string;
  viewMode: 'tree' | 'list';
  expandedDirs: Set<string>;
  fileTree: TreeNode[];
  changeCounts: Record<ChangeKind, number>;
  changeKindLabels: Record<ChangeKind, string>;
  reviewPosition: number;
  language: AppSettings['language'];
  t: ChangesTabCopy;
  onSetViewMode: (mode: 'tree' | 'list') => void;
  onToggleDir: (path: string) => void;
  onSelectChangeFile: (filePath: string) => void;
  onAccept: (filePath: string) => void;
  onRevert: (filePath: string) => void;
}

export function ChangesFileNavigator({
  changedFiles,
  selectedChangeFile,
  viewMode,
  expandedDirs,
  fileTree,
  changeCounts,
  changeKindLabels,
  reviewPosition,
  language,
  t,
  onSetViewMode,
  onToggleDir,
  onSelectChangeFile,
  onAccept,
  onRevert,
  workspaceChanges = false,
  stagedFilePaths,
  unstagedFilePaths,
  busy = false,
  onStageFile,
  onUnstageFile,
}: ChangesFileNavigatorProps) {
  const [filenameFilter, setFilenameFilter] = useState('');
  const [kindFilter, setKindFilter] = useState<ChangeKind | null>(null);
  const [collapsedFilterDirs, setCollapsedFilterDirs] = useState<Set<string>>(new Set());
  const query = filenameFilter.trim().toLowerCase();
  const hasFilters = Boolean(query || kindFilter);
  const filteredFiles = useMemo(
    () =>
      changedFiles.filter(
        (file) =>
          (!query || file.filePath.toLowerCase().includes(query)) &&
          (!kindFilter || file.kind === kindFilter)
      ),
    [changedFiles, query, kindFilter]
  );
  const visibleTree = useMemo(
    () => (hasFilters ? buildFileTree(filteredFiles) : fileTree),
    [hasFilters, filteredFiles, fileTree]
  );
  const visibleExpandedDirs = useMemo(() => {
    if (!hasFilters) return expandedDirs;
    const paths = new Set(expandedDirs);
    const revealAncestors = (nodes: TreeNode[]) => {
      for (const node of nodes) {
        if (node.isDir) {
          paths.add(node.path);
          revealAncestors(node.children);
        }
      }
    };
    revealAncestors(visibleTree);
    for (const path of collapsedFilterDirs) paths.delete(path);
    return paths;
  }, [expandedDirs, hasFilters, visibleTree, collapsedFilterDirs]);
  const toggleDir = (path: string) => {
    if (!hasFilters) {
      onToggleDir(path);
      return;
    }
    setCollapsedFilterDirs((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };
  const filterLabel = language === 'zh' ? '筛选文件' : 'Filter files';
  const clearLabel = language === 'zh' ? '清除筛选' : 'Clear filters';
  const clearFilters = () => {
    setFilenameFilter('');
    setKindFilter(null);
    setCollapsedFilterDirs(new Set());
  };
  const actions = {
    workspaceChanges,
    stagedFilePaths,
    unstagedFilePaths,
    busy,
    onStageFile,
    onUnstageFile,
    stageLabel: t.stageFile,
    unstageLabel: t.unstageFile,
  };
  const revertLabel = workspaceChanges ? t.discardFile : t.revertFile;

  return (
    <section
      data-changes-file-navigator
      className="min-w-0 rounded-md border border-border-subtle bg-panel/35 p-1.5"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-text-200">
          {hasFilters ? `${filteredFiles.length}/${changedFiles.length}` : changedFiles.length}{' '}
          {t.changedFiles}
        </span>
        <div className="flex items-center gap-1">
          <span className="rounded border border-border-subtle bg-control px-1.5 py-0.5 text-[10px] text-text-500">
            {reviewPosition}/{changedFiles.length}
          </span>
          <div className="flex items-center gap-0.5 rounded-md bg-control p-0.5">
            <button
              type="button"
              onClick={() => onSetViewMode('tree')}
              className={`rounded px-1 py-0.5 text-[9px] transition-colors ${
                viewMode === 'tree'
                  ? 'bg-panel-elevated text-text-200 shadow-control'
                  : 'text-text-500 hover:text-text-300'
              }`}
              title={t.treeView}
            >
              <Folder size={10} />
            </button>
            <button
              type="button"
              onClick={() => onSetViewMode('list')}
              className={`rounded px-1 py-0.5 text-[9px] transition-colors ${
                viewMode === 'list'
                  ? 'bg-panel-elevated text-text-200 shadow-control'
                  : 'text-text-500 hover:text-text-300'
              }`}
              title={t.listView}
            >
              <FileDiff size={10} />
            </button>
          </div>
        </div>
      </div>
      <label className="mb-2 flex items-center gap-1.5 rounded border border-border-subtle bg-control px-2 py-1 text-text-500 focus-within:border-accent/50">
        <Search size={11} className="shrink-0" />
        <input
          type="text"
          value={filenameFilter}
          onChange={(event) => {
            setFilenameFilter(event.target.value);
            setCollapsedFilterDirs(new Set());
          }}
          aria-label={filterLabel}
          placeholder={`${filterLabel}…`}
          className="min-w-0 flex-1 bg-transparent text-[11px] text-text-200 outline-none placeholder:text-text-500"
        />
      </label>
      <div
        className="mb-2 flex flex-wrap gap-x-2 gap-y-1 text-[10.5px] text-text-500"
        data-changes-kind-filter-row
      >
        {(Object.keys(changeCounts) as ChangeKind[])
          .filter((kind) => changeCounts[kind] > 0)
          .map((kind) => (
            <button
              key={kind}
              type="button"
              aria-pressed={kindFilter === kind}
              data-changes-kind-filter={kind}
              onClick={() => {
                setKindFilter((current) => (current === kind ? null : kind));
                setCollapsedFilterDirs(new Set());
              }}
              className={`inline-flex items-center gap-1 rounded px-1 py-0.5 transition-colors ${kindFilter === kind ? 'bg-accent/10 text-text-100 ring-1 ring-accent/30' : 'hover:bg-control-hover hover:text-text-200'}`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  kind === 'added'
                    ? 'bg-success'
                    : kind === 'deleted'
                      ? 'bg-danger'
                      : kind === 'renamed'
                        ? 'bg-warning'
                        : kind === 'untracked'
                          ? 'bg-text-500'
                          : 'bg-accent'
                }`}
              />
              {changeKindLabels[kind]} {changeCounts[kind]}
            </button>
          ))}
      </div>
      <div className="space-y-0.5">
        {filteredFiles.length === 0 ? (
          <div role="status" className="px-2 py-5 text-center text-[11px] text-text-500">
            <p>
              {hasFilters
                ? language === 'zh'
                  ? '没有匹配的文件'
                  : 'No matching files'
                : language === 'zh'
                  ? '暂无文件变更'
                  : 'No changed files'}
            </p>
            {hasFilters && (
              <button
                type="button"
                onClick={clearFilters}
                className="mt-2 rounded px-2 py-1 text-accent hover:bg-accent/10"
              >
                {clearLabel}
              </button>
            )}
          </div>
        ) : viewMode === 'tree' ? (
          visibleTree.map((node) => (
            <TreeNodeView
              key={node.path}
              node={node}
              depth={0}
              selectedFilePath={selectedChangeFile ?? ''}
              expandedDirs={visibleExpandedDirs}
              onToggleDir={toggleDir}
              onSelectFile={onSelectChangeFile}
              onAccept={(fp) => void onAccept(fp)}
              onRevert={(fp) => void onRevert(fp)}
              revertLabel={revertLabel}
              language={language}
              {...actions}
            />
          ))
        ) : (
          filteredFiles.map((item) => (
            <ChangeFileRow
              key={item.filePath}
              file={item}
              selectedFilePath={selectedChangeFile ?? ''}
              language={language}
              onSelectFile={onSelectChangeFile}
              onAccept={onAccept}
              onRevert={onRevert}
              revertLabel={revertLabel}
              {...actions}
            />
          ))
        )}
      </div>
    </section>
  );
}
