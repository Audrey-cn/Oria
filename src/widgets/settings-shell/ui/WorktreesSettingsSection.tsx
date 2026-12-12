import { useCallback, useEffect, useState } from 'react';
import { Code2, FolderOpen, RefreshCw, Sparkles, Trash2 } from 'lucide-react';

import { Button, SettingsCard, SettingsSection, SettingsStateRow } from '../../../shared/ui';

type Binding = PublicWorktreeBindingSnapshot;

export function WorktreesSettingsSection({ t }: { t: Record<string, string> }) {
  const [bindings, setBindings] = useState<Binding[] | null>(null);
  const [error, setError] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pruning, setPruning] = useState(false);
  const load = useCallback(() => {
    const api = typeof window === 'undefined' ? undefined : window.electronAPI?.worktree?.oriaCore;
    if (typeof api?.listAll !== 'function') {
      setBindings([]);
      setLoading(false);
      return;
    }
    setError(false);
    setLoading(true);
    void api
      .listAll()
      .then((result) => {
        if (result?.ok && Array.isArray(result.bindings)) setBindings(result.bindings);
        else {
          setBindings([]);
          setError(true);
        }
      })
      .catch(() => {
        setBindings([]);
        setError(true);
      })
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const runAction = async (id: string, action: () => Promise<{ ok: boolean; error?: string }>) => {
    setBusyId(id);
    setActionError(null);
    try {
      const result = await action();
      if (!result.ok) setActionError(result.error ?? t.worktreeActionFailed ?? 'Action failed');
      return result.ok;
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause));
      return false;
    } finally {
      setBusyId(null);
    }
  };

  const sessionIdForBinding = async (binding: Binding): Promise<string | undefined> => {
    const listSessions = window.electronAPI?.oriaCore?.listSessions;
    const listed = listSessions ? await listSessions().catch(() => []) : [];
    return listed.find(
      (candidate) => candidate.workspaceKind === 'project' && candidate.cwd === binding.worktreeRoot
    )?.sessionId;
  };

  const openInEditor = (binding: Binding) =>
    runAction(binding.id, async () => {
      const open = window.electronAPI?.filesystem?.openInEditor;
      if (!open) return { ok: false, error: t.unavailable ?? 'Editor is unavailable.' };
      return open(binding.worktreeRoot, 'auto', await sessionIdForBinding(binding));
    });

  const reveal = (binding: Binding) =>
    runAction(binding.id, async () => {
      const show = window.electronAPI?.showItemInFolder;
      if (!show) return { ok: false, error: t.unavailable ?? 'Finder is unavailable.' };
      const result = await show(binding.worktreeRoot);
      return { ok: result?.ok ?? false, error: result?.error };
    });

  const remove = async (binding: Binding) => {
    // Delete authorizes through the Oria Core session whose cwd is the worktree.
    const sessionId = await sessionIdForBinding(binding);
    if (!sessionId) {
      setActionError(
        t.worktreeNoSession ??
          'No session is attached to this worktree. Prune stale entries instead.'
      );
      return;
    }
    if (!window.confirm(t.worktreeDeleteConfirm ?? `Delete worktree "${binding.branch}"?`)) return;
    const deleted = await runAction(binding.id, async () => {
      const remove = window.electronAPI?.worktree?.oriaCore?.delete;
      if (!remove) return { ok: false, error: t.unavailable ?? 'Worktrees are unavailable.' };
      const result = await remove({ sessionId, bindingId: binding.id });
      return { ok: result?.ok ?? false, error: result?.error };
    });
    if (deleted) load();
  };

  const prune = async () => {
    setPruning(true);
    setActionError(null);
    try {
      const reconcile = window.electronAPI?.worktree?.oriaCore?.reconcile;
      const result = reconcile ? await reconcile() : { ok: false, error: 'Worktrees unavailable.' };
      if (!result.ok) setActionError(result.error ?? 'Prune failed');
    } catch (cause) {
      setActionError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPruning(false);
      load();
    }
  };

  const actionButton =
    'flex h-7 w-7 shrink-0 items-center justify-center rounded text-text-400 hover:bg-control-hover hover:text-text-100 disabled:opacity-40';

  return (
    <div data-settings-view="worktrees">
      <div className="flex flex-col gap-[var(--settings-section-gap)]">
        <SettingsSection
          title={t.worktrees ?? 'Worktrees'}
          actions={
            <div className="flex items-center gap-2">
              <Button variant="secondary" size="sm" onClick={prune} disabled={pruning}>
                <Sparkles size={13} /> {t.worktreePrune ?? 'Prune Stale'}
              </Button>
              <Button variant="secondary" size="sm" onClick={load} disabled={loading}>
                <RefreshCw size={13} /> {t.worktreeRefresh ?? 'Refresh'}
              </Button>
            </div>
          }
        >
          {actionError ? (
            <div role="alert" className="mb-2 text-xs text-danger">
              {actionError}
            </div>
          ) : null}
          {error ? (
            <SettingsCard>
              <SettingsStateRow
                state="error"
                title={t.worktreesLoadError ?? 'Failed to load worktrees'}
              />
            </SettingsCard>
          ) : loading && bindings === null ? (
            <SettingsCard>
              <SettingsStateRow state="loading" title={t.loading ?? 'Loading'} />
            </SettingsCard>
          ) : bindings !== null && bindings.length === 0 ? (
            <SettingsCard>
              <SettingsStateRow
                state="empty"
                title={t.worktreesEmptyTitle ?? 'No worktrees yet'}
                description={t.worktreesEmptyBody ?? 'Worktrees created by Oria will appear here'}
              />
            </SettingsCard>
          ) : bindings !== null ? (
            <SettingsCard>
              <div data-worktree-list className="flex flex-col gap-px p-2">
                {bindings.map((binding) => (
                  <div
                    key={binding.id}
                    data-worktree-row={binding.id}
                    className="flex min-h-10 items-center justify-between gap-4 rounded-lg px-2 py-2"
                  >
                    <div className="flex min-w-0 flex-col">
                      <span className="truncate text-sm font-medium text-text-100">
                        {binding.branch}
                      </span>
                      <span className="truncate text-xs text-text-400">{binding.worktreeRoot}</span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <span className="rounded-full border border-border-subtle bg-control px-2 py-0.5 text-[11px] text-text-400">
                        {binding.state}
                      </span>
                      <button
                        type="button"
                        data-worktree-open-editor={binding.id}
                        title={t.worktreeOpen ?? 'Open in editor'}
                        aria-label={t.worktreeOpen ?? 'Open in editor'}
                        disabled={busyId === binding.id}
                        className={actionButton}
                        onClick={() => void openInEditor(binding)}
                      >
                        <Code2 size={14} />
                      </button>
                      <button
                        type="button"
                        data-worktree-reveal={binding.id}
                        title={t.worktreeReveal ?? 'Reveal in Finder'}
                        aria-label={t.worktreeReveal ?? 'Reveal in Finder'}
                        disabled={busyId === binding.id}
                        className={actionButton}
                        onClick={() => void reveal(binding)}
                      >
                        <FolderOpen size={14} />
                      </button>
                      <button
                        type="button"
                        data-worktree-delete={binding.id}
                        title={t.worktreeDelete ?? 'Delete worktree'}
                        aria-label={t.worktreeDelete ?? 'Delete worktree'}
                        disabled={busyId === binding.id}
                        className={`${actionButton} hover:text-danger`}
                        onClick={() => void remove(binding)}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </SettingsCard>
          ) : null}
        </SettingsSection>
      </div>
    </div>
  );
}
