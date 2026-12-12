import { useRef, useState } from 'react';
import { ChevronRight, FileText, Folder, FolderOpen, Pencil, Trash2 } from 'lucide-react';

interface FileNode {
  name: string;
  path: string;
  isDirectory: boolean;
  children?: FileNode[];
  isExpanded?: boolean;
}

export interface FileActionTarget {
  isDirectory: boolean;
  /** Display name (basename) shown in dialogs. */
  name: string;
  /** Absolute path on disk. */
  path: string;
}

/**
 * Opt-in row actions (rename / delete). Only passed by FileExplorer when the
 * `fileActions` prop is on AND the F12 bridge (`filesystem.renamePath` /
 * `filesystem.trashPath`) is present; when undefined the tree renders exactly
 * as the read-only variant. Rename is inline VS Code style (an input replacing
 * the row label, driven by `renamingPath`); delete routes through ONE shared
 * confirm dialog rendered at the explorer level.
 */
export interface FileTreeActions {
  renamingPath: string | null;
  renameLabel: string;
  deleteLabel: string;
  renameInputLabel: string;
  onRenameStart: (target: FileActionTarget) => void;
  onRenameCancel: () => void;
  /** Returns true when the rename was committed (editor closes); false keeps
   *  the editor open with focus so the user can retry after an error. */
  onCommitRename: (path: string, newName: string) => Promise<boolean>;
  onDeleteRequest: (target: FileActionTarget) => void;
}

interface TreeNodeProps {
  node: FileNode;
  expandedPaths: Set<string>;
  selectedPath: string | null;
  onToggleExpand: (path: string, isDirectory: boolean) => void;
  onSelectFile: (path: string) => void;
  level?: number;
  actions?: FileTreeActions;
}

interface FileTreeProps {
  nodes: FileNode[];
  expandedPaths: Set<string>;
  selectedPath: string | null;
  onToggleExpand: (path: string, isDirectory: boolean) => void;
  onSelectFile: (path: string) => void;
  actions?: FileTreeActions;
}

function fileIconColor(name: string) {
  const ext = name.split('.').pop()?.toLowerCase();
  if (['ts', 'tsx', 'js', 'jsx', 'go'].includes(ext || '')) return 'text-accent';
  if (['py', 'pyc', 'json', 'yaml', 'yml'].includes(ext || '')) return 'text-warning';
  if (ext === 'rs') return 'text-danger';
  if (ext === 'md') return 'text-text-400';
  if (ext === 'toml') return 'text-skill';
  return 'text-text-400';
}

function matchesSelectedPath(nodePath: string, selectedPath: string | null) {
  if (!selectedPath) return false;
  const normalizedNode = nodePath.replace(/\\/g, '/').replace(/\/+$/, '');
  const normalizedSelected = selectedPath.replace(/\\/g, '/').replace(/\/+$/, '');
  return normalizedNode === normalizedSelected || normalizedNode.endsWith(`/${normalizedSelected}`);
}

interface InlineRenameInputProps {
  ariaLabel: string;
  /** Display name (basename) to seed the editor. */
  name: string;
  /** Absolute path being renamed. */
  path: string;
  onCommit: (path: string, newName: string) => Promise<boolean>;
  /** Closes the editor (cancel semantics, or after a successful commit). */
  onClose: () => void;
}

/** The in-row rename editor (VS Code style): seeded with the name (stem
 *  pre-selected), commits on Enter/blur, cancels on Esc. Empty/unchanged names
 *  close without a write. A failed commit keeps the editor open for retry. */
function InlineRenameInput({ ariaLabel, name, path, onCommit, onClose }: InlineRenameInputProps) {
  const [value, setValue] = useState(name);
  const inputRef = useRef<HTMLInputElement>(null);
  // Enter then the resulting blur must not both commit; latch on first finish.
  const done = useRef(false);

  const finish = async (commit: boolean) => {
    if (done.current) return;
    done.current = true;
    const next = value.trim();

    if (commit && next && next !== name) {
      const committed = await onCommit(path, next);
      if (!committed) {
        // The explorer surfaces the error envelope; keep focus for retry.
        done.current = false;
        if (typeof inputRef.current?.focus === 'function') inputRef.current.focus();
        return;
      }
    }

    onClose();
  };

  return (
    <input
      ref={inputRef}
      aria-label={ariaLabel}
      autoComplete="off"
      autoFocus
      className="min-w-0 flex-1 rounded-sm border border-accent/40 bg-panel-elevated px-1 py-0 text-sm text-text-100 outline-none focus:border-accent"
      onBlur={() => void finish(true)}
      onChange={(event) => setValue(event.target.value)}
      onClick={(event) => event.stopPropagation()}
      onFocus={(event) => {
        const dot = event.currentTarget.value.lastIndexOf('.');
        event.currentTarget.setSelectionRange(0, dot > 0 ? dot : event.currentTarget.value.length);
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Enter') {
          event.preventDefault();
          void finish(true);
        } else if (event.key === 'Escape') {
          event.preventDefault();
          void finish(false);
        }
      }}
      spellCheck={false}
      value={value}
    />
  );
}

function TreeNode({
  node,
  expandedPaths,
  selectedPath,
  onToggleExpand,
  onSelectFile,
  level = 0,
  actions,
}: TreeNodeProps) {
  const isExpanded = expandedPaths.has(node.path);
  const isSelected = matchesSelectedPath(node.path, selectedPath);

  if (!actions) {
    return (
      <div>
        <button
          type="button"
          className={`flex h-8 w-full items-center gap-1.5 px-2 text-left text-sm transition-colors ${
            isSelected
              ? 'bg-control-active text-text-100 shadow-control'
              : 'text-text-300 hover:bg-control-hover hover:text-text-200'
          }`}
          style={{ paddingLeft: `${level * 14 + 8}px` }}
          onClick={() => {
            if (node.isDirectory) {
              onToggleExpand(node.path, node.isDirectory);
              return;
            }
            onSelectFile(node.path);
          }}
          data-file-tree-node={node.path}
          data-file-tree-selected={isSelected ? 'true' : undefined}
        >
          {node.isDirectory ? (
            <>
              <ChevronRight
                size={14}
                className={`shrink-0 transition-transform duration-200 ${isExpanded ? 'rotate-90' : ''}`}
              />
              {isExpanded ? (
                <FolderOpen size={14} className="shrink-0 text-warning" />
              ) : (
                <Folder size={14} className="shrink-0 text-warning" />
              )}
            </>
          ) : (
            <>
              <span className="w-4 shrink-0" />
              <FileText size={14} className={`shrink-0 ${fileIconColor(node.name)}`} />
            </>
          )}
          <span className="min-w-0 truncate">{node.name}</span>
        </button>

        {node.isDirectory && isExpanded && node.children && (
          <div>
            {node.children.map((child) => (
              <TreeNode
                key={child.path}
                node={child}
                expandedPaths={expandedPaths}
                selectedPath={selectedPath}
                onToggleExpand={onToggleExpand}
                onSelectFile={onSelectFile}
                level={level + 1}
              />
            ))}
          </div>
        )}
      </div>
    );
  }

  const isEditing = actions.renamingPath === node.path;
  const actionTarget: FileActionTarget = {
    isDirectory: node.isDirectory,
    name: node.name,
    path: node.path,
  };
  const rowIcon = node.isDirectory ? (
    <>
      <ChevronRight
        size={14}
        className={`shrink-0 transition-transform duration-200 ${isExpanded ? 'rotate-90' : ''}`}
      />
      {isExpanded ? (
        <FolderOpen size={14} className="shrink-0 text-warning" />
      ) : (
        <Folder size={14} className="shrink-0 text-warning" />
      )}
    </>
  ) : (
    <>
      <span className="w-4 shrink-0" />
      <FileText size={14} className={`shrink-0 ${fileIconColor(node.name)}`} />
    </>
  );

  return (
    <div>
      <div className="group/file-row relative">
        {isEditing ? (
          <div
            className={`flex h-8 w-full items-center gap-1.5 px-2 text-left text-sm ${
              isSelected ? 'bg-control-active text-text-100 shadow-control' : 'text-text-300'
            }`}
            style={{ paddingLeft: `${level * 14 + 8}px` }}
            data-file-tree-node={node.path}
            data-file-tree-editing="true"
          >
            {rowIcon}
            <InlineRenameInput
              ariaLabel={actions.renameInputLabel}
              name={node.name}
              path={node.path}
              onCommit={actions.onCommitRename}
              onClose={actions.onRenameCancel}
            />
          </div>
        ) : (
          <button
            type="button"
            className={`flex h-8 w-full items-center gap-1.5 px-2 text-left text-sm transition-colors ${
              isSelected
                ? 'bg-control-active text-text-100 shadow-control'
                : 'text-text-300 hover:bg-control-hover hover:text-text-200'
            }`}
            style={{ paddingLeft: `${level * 14 + 8}px` }}
            onClick={() => {
              if (node.isDirectory) {
                onToggleExpand(node.path, node.isDirectory);
                return;
              }
              onSelectFile(node.path);
            }}
            data-file-tree-node={node.path}
            data-file-tree-selected={isSelected ? 'true' : undefined}
          >
            {rowIcon}
            <span className="min-w-0 truncate">{node.name}</span>
          </button>
        )}

        {!isEditing && (
          <div
            className="absolute right-1 top-1/2 hidden -translate-y-1/2 items-center gap-0.5 group-hover/file-row:flex focus-within:flex"
            data-file-tree-actions={node.path}
          >
            <button
              type="button"
              aria-label={actions.renameLabel}
              title={actions.renameLabel}
              data-file-action="rename"
              className="flex h-6 w-6 items-center justify-center rounded-md text-text-400 transition-colors hover:bg-control-hover hover:text-text-200"
              onClick={(event) => {
                event.stopPropagation();
                actions.onRenameStart(actionTarget);
              }}
            >
              <Pencil size={13} />
            </button>
            <button
              type="button"
              aria-label={actions.deleteLabel}
              title={actions.deleteLabel}
              data-file-action="delete"
              className="flex h-6 w-6 items-center justify-center rounded-md text-text-400 transition-colors hover:bg-control-hover hover:text-danger"
              onClick={(event) => {
                event.stopPropagation();
                actions.onDeleteRequest(actionTarget);
              }}
            >
              <Trash2 size={13} />
            </button>
          </div>
        )}
      </div>

      {node.isDirectory && isExpanded && node.children && (
        <div>
          {node.children.map((child) => (
            <TreeNode
              key={child.path}
              node={child}
              expandedPaths={expandedPaths}
              selectedPath={selectedPath}
              onToggleExpand={onToggleExpand}
              onSelectFile={onSelectFile}
              level={level + 1}
              actions={actions}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function FileTree({
  nodes,
  expandedPaths,
  selectedPath,
  onToggleExpand,
  onSelectFile,
  actions,
}: FileTreeProps) {
  return (
    <div className="h-full min-h-0 overflow-y-auto">
      {nodes.map((node) => (
        <TreeNode
          key={node.path}
          node={node}
          expandedPaths={expandedPaths}
          selectedPath={selectedPath}
          onToggleExpand={onToggleExpand}
          onSelectFile={onSelectFile}
          actions={actions}
        />
      ))}
    </div>
  );
}
