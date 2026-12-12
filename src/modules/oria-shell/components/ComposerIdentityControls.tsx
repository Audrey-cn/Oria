import { useBrowserViewOcclusion } from '../../../shared/lib/browserViewOcclusion';
import { Check, ChevronDown, Folder, FolderPlus, Search } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';

import { tLang } from '../../../shared/i18n';
import type { AppSettings } from '../../../types';
import type { OriaCoreComposerWorkspaceOption } from '../model/oriaCoreComposerIdentity';

interface ComposerIdentityControlsProps {
  language: AppSettings['language'];
  editable: boolean;
  authorityKey: string;
  selectedWorkspace: OriaCoreComposerWorkspaceOption | null;
  workspaces: readonly OriaCoreComposerWorkspaceOption[];
  onSelectWorkspace(workspace: OriaCoreComposerWorkspaceOption | null): void | Promise<unknown>;
  onAddProject(): void | Promise<unknown>;
}

type OpeningFocus = 'search' | 'first' | 'last-option';

function normalized(value: string): string {
  return value.trim().toLocaleLowerCase();
}

export function ComposerIdentityControls({
  language,
  editable,
  authorityKey,
  selectedWorkspace,
  workspaces,
  onSelectWorkspace,
  onAddProject,
}: ComposerIdentityControlsProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  useBrowserViewOcclusion(editable && menuOpen);
  const [workspaceQuery, setWorkspaceQuery] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const workspaceTriggerRef = useRef<HTMLButtonElement>(null);
  const workspaceMenuRef = useRef<HTMLDivElement>(null);
  const workspaceSearchRef = useRef<HTMLInputElement>(null);
  const pendingFocusRef = useRef<OpeningFocus | null>(null);
  const workspaceLabel = tLang(language, 'oriaCore.composer.workspace');
  // 触发器空态显示保留 Oria 自有（无项目 · 最近 / No project · Recent）。
  const projectlessLabel = tLang(language, 'oriaCore.composer.projectlessRecent');
  // 菜单项 = 镜像 Codex composer.home.localProjectToChatProjectlessAction（C1-6 R1：
  // zh-CN-BQr_ouOR.js 不在项目中工作 / app-initial defaultMessage Don't work in a project）。
  const projectlessActionLabel = tLang(language, 'oriaCore.composer.projectlessAction');
  const duplicateWorkspaceName = Boolean(
    selectedWorkspace &&
    workspaces.some(
      (workspace) =>
        workspace.key !== selectedWorkspace.key && workspace.name === selectedWorkspace.name
    )
  );
  const selectedWorkspaceLabel = selectedWorkspace
    ? `${selectedWorkspace.name}${
        duplicateWorkspaceName || selectedWorkspace.durableFallback
          ? ` · ${selectedWorkspace.path}`
          : ''
      }`
    : projectlessLabel;
  // localCwdDropdown R1（C2-3）：触发器 aria/title 双态——空态 chooseProjectAccessibleLabel/
  // selectProjectTooltip，已选态 changeProjectAccessibleLabel（ICU {projectName} 静态化）/
  // changeProjectTooltip。可见文案（工作区 + 名称）保持 Oria 自有，仅可访问名/tooltip 对齐；
  // {name} 用 selectedWorkspaceLabel（重名/降级时带路径）以保留 C1-6 消歧信息。
  const workspaceTriggerAria = selectedWorkspace
    ? tLang(language, 'oriaCore.composer.cwdTriggerSelectedAria', { name: selectedWorkspaceLabel })
    : tLang(language, 'oriaCore.composer.cwdTriggerEmptyAria');
  const workspaceTriggerTitle = selectedWorkspace
    ? tLang(language, 'oriaCore.composer.cwdTriggerSelectedTitle')
    : tLang(language, 'oriaCore.composer.cwdTriggerEmptyTitle');
  const filteredWorkspaces = useMemo(() => {
    const query = normalized(workspaceQuery);
    if (!query) return [...workspaces];
    return workspaces.filter(
      (workspace) =>
        normalized(workspace.name).includes(query) || normalized(workspace.path).includes(query)
    );
  }, [workspaceQuery, workspaces]);
  const closeMenu = (restoreFocus = true) => {
    setMenuOpen(false);
    if (restoreFocus) workspaceTriggerRef.current?.focus();
  };

  const menuItems = useCallback(
    () =>
      Array.from(
        workspaceMenuRef.current?.querySelectorAll<HTMLButtonElement>(
          'button[role="menuitemradio"], button[role="menuitem"]'
        ) ?? []
      ).filter((item) => !item.disabled),
    []
  );

  const radioItems = useCallback(
    () => menuItems().filter((item) => item.getAttribute('role') === 'menuitemradio'),
    [menuItems]
  );

  const openWithFocus = (target: OpeningFocus) => {
    pendingFocusRef.current = target;
    setMenuOpen(true);
  };

  const toggleWithSearchFocus = () => {
    if (menuOpen) closeMenu();
    else openWithFocus('search');
  };

  useLayoutEffect(() => {
    setMenuOpen(false);
    setWorkspaceQuery('');
    pendingFocusRef.current = null;
  }, [editable, authorityKey]);

  useLayoutEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending || !menuOpen) return;
    pendingFocusRef.current = null;
    if (pending === 'search') {
      workspaceSearchRef.current?.focus();
      return;
    }
    const options = radioItems();
    options[pending === 'first' ? 0 : options.length - 1]?.focus();
  }, [menuOpen, radioItems]);

  useEffect(() => {
    if (!menuOpen || typeof document === 'undefined') return;
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) closeMenu(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [menuOpen]);

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'Home') {
      event.preventDefault();
      openWithFocus('first');
    } else if (event.key === 'ArrowUp' || event.key === 'End') {
      event.preventDefault();
      openWithFocus('last-option');
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      toggleWithSearchFocus();
    } else if (event.key === 'Escape' && menuOpen) {
      event.preventDefault();
      closeMenu();
    }
  };

  const handleItemKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const items = menuItems();
    const index = items.indexOf(event.currentTarget);
    const last = items.length - 1;
    let target: number | null = null;
    if (event.key === 'ArrowDown') target = index === last ? 0 : index + 1;
    else if (event.key === 'ArrowUp') target = index === 0 ? last : index - 1;
    else if (event.key === 'Home') target = 0;
    else if (event.key === 'End') target = last;
    else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.click();
      return;
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeMenu();
      return;
    }
    if (target !== null && target >= 0) {
      event.preventDefault();
      items[target]?.focus();
    }
  };

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    closeMenu();
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeMenu();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const options = radioItems();
    options[event.key === 'ArrowDown' ? 0 : options.length - 1]?.focus();
  };

  return (
    <div
      ref={rootRef}
      data-oria-core-composer-identity
      className="flex min-w-0 max-w-full flex-initial flex-nowrap items-center justify-start gap-2"
      style={{ flex: '0 1 auto', gap: 8, justifyContent: 'flex-start' }}
    >
      <div className="relative min-w-0 max-w-[260px] flex-[0_1_auto]">
        <button
          ref={workspaceTriggerRef}
          type="button"
          data-oria-core-workspace-trigger
          data-oria-core-identity-readonly={!editable || undefined}
          aria-label={workspaceTriggerAria}
          aria-haspopup="menu"
          aria-expanded={editable ? menuOpen : undefined}
          title={workspaceTriggerTitle}
          disabled={!editable}
          onClick={toggleWithSearchFocus}
          onKeyDown={handleTriggerKeyDown}
          className="inline-flex h-8 w-full min-w-0 items-center gap-1.5 rounded-md px-2 text-xs text-text-400 transition-colors hover:bg-control-hover hover:text-text-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oria-accent)] focus-visible:outline-offset-2 disabled:cursor-default disabled:opacity-80"
        >
          <Folder size={13} className="shrink-0" />
          <span className="shrink-0 text-text-500">{workspaceLabel}</span>
          <span className="min-w-0 truncate text-text-300">{selectedWorkspaceLabel}</span>
          {editable ? <ChevronDown size={12} className="shrink-0 opacity-60" /> : null}
        </button>
        {editable && menuOpen ? (
          <div
            ref={workspaceMenuRef}
            role="menu"
            aria-label={workspaceLabel}
            data-oria-core-identity-menu="workspace"
            onKeyDown={handleMenuKeyDown}
            className="absolute bottom-full left-0 z-popover mb-1 w-[340px] max-w-[calc(100vw-24px)] overflow-hidden rounded-[10px] border border-border-subtle surface-floating shadow-popover"
          >
            <div className="border-b border-border-subtle p-2">
              <label className="relative block">
                <Search
                  aria-hidden="true"
                  size={13}
                  className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-text-500"
                />
                <input
                  ref={workspaceSearchRef}
                  data-oria-core-workspace-search
                  aria-label={tLang(language, 'oriaCore.composer.searchWorkspace')}
                  placeholder={tLang(language, 'oriaCore.composer.cwdSearchPlaceholder')}
                  value={workspaceQuery}
                  onChange={(event) => setWorkspaceQuery(event.target.value)}
                  onKeyDown={handleSearchKeyDown}
                  className="h-8 w-full rounded-md border border-border bg-control pl-8 pr-2 text-xs text-text-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oria-accent)] focus-visible:outline-offset-2"
                />
              </label>
            </div>
            <div className="max-h-64 overflow-y-auto p-1">
              <button
                type="button"
                role="menuitemradio"
                data-oria-core-workspace-option="projectless"
                aria-checked={selectedWorkspace === null}
                onClick={() => {
                  void onSelectWorkspace(null);
                  closeMenu();
                }}
                onKeyDown={handleItemKeyDown}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-text-300 hover:bg-control-hover hover:text-text-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oria-accent)] focus-visible:outline-offset-2"
              >
                <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                  {selectedWorkspace === null ? <Check size={13} /> : null}
                </span>
                <span>{projectlessActionLabel}</span>
              </button>
              {/* localCwdDropdown.noProjectsFound R1（C2-3）：搜索/无项目空态行（Codex 空态行
                  px-3 py-2 text-sm text-codex-description → R2 菜单行节奏 text-xs + text-text-500）。
                  Codex 菜单另有调用方 emptyMessage（查询无结果）——桌面 picker 与 noProjectsFound
                  同文案未分开取证 → 双态合并为一行。 */}
              {filteredWorkspaces.length === 0 ? (
                <div data-oria-core-workspace-empty className="px-3 py-2 text-xs text-text-500">
                  {tLang(language, 'oriaCore.composer.cwdEmptyResults')}
                </div>
              ) : null}
              {filteredWorkspaces.map((workspace) => {
                const selected = workspace.key === selectedWorkspace?.key;
                return (
                  <button
                    key={workspace.key}
                    type="button"
                    role="menuitemradio"
                    data-oria-core-workspace-option={workspace.key}
                    aria-checked={selected}
                    onClick={() => {
                      void onSelectWorkspace(workspace);
                      closeMenu();
                    }}
                    onKeyDown={handleItemKeyDown}
                    className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-xs text-text-300 hover:bg-control-hover hover:text-text-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oria-accent)] focus-visible:outline-offset-2"
                  >
                    <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                      {selected ? <Check size={13} /> : <Folder size={13} />}
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{workspace.name}</span>
                      <span className="block truncate text-[10px] text-text-500">
                        <span data-sensitive>{workspace.path}</span>
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="border-t border-border-subtle p-1">
              <button
                type="button"
                role="menuitem"
                data-oria-core-add-project
                onClick={() => {
                  void onAddProject();
                  closeMenu();
                }}
                onKeyDown={handleItemKeyDown}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-text-300 hover:bg-control-hover hover:text-text-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--oria-accent)] focus-visible:outline-offset-2"
              >
                <FolderPlus size={13} />
                {/* localCwdDropdown.addLocalWorkspaceRoot R1（C2-3）：添加本地项目/Add local project
                    （镜像 Codex 菜单尾行，原 addProjectFolder 值「添加项目文件夹…」为 C1-6 自造文案） */}
                {tLang(language, 'oriaCore.composer.cwdAddLocalProject')}
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
