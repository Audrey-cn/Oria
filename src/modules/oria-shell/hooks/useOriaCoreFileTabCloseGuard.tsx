import { useCallback, useEffect, useMemo, useState } from 'react';
import { ConfirmDialog } from '../../../shared/ui/ConfirmDialog';
import { parseWorkspaceFileLink } from '../../chat-shell';
import type { OriaCoreDesktopWorkspaceSessionState } from '../model/desktop-workspace-state';
import {
  discardOriaCoreFileDraft,
  oriaCoreFileEditorKey,
  useOriaCoreDirtyFileKeys,
} from './useOriaCoreFileEditor';

export function useOriaCoreFileTabDrafts(
  sessionId: string,
  workspaceRoot: string | undefined,
  previews: OriaCoreDesktopWorkspaceSessionState['previewTabs']
) {
  const dirtyKeys = useOriaCoreDirtyFileKeys();
  const fileKeysByTab = useMemo(
    () =>
      new Map(
        previews.flatMap(({ id, target }) =>
          target.kind === 'file'
            ? [
                [
                  id,
                  oriaCoreFileEditorKey(
                    sessionId,
                    workspaceRoot,
                    parseWorkspaceFileLink(target.path).path
                  ),
                ] as const,
              ]
            : []
        )
      ),
    [sessionId, workspaceRoot, previews]
  );
  const dirtyFileTabIds = useMemo(
    () => new Set([...fileKeysByTab].filter(([, key]) => dirtyKeys.has(key)).map(([id]) => id)),
    [fileKeysByTab, dirtyKeys]
  );
  return { fileKeysByTab, dirtyFileTabIds };
}

/** Shared by header/panel tabs, batch actions and the preview close shortcut. */
export function useOriaCoreFileTabCloseGuard({
  sessionId,
  workspaceRoot,
  previews,
  language,
  closeTab,
}: {
  sessionId: string;
  workspaceRoot: string | undefined;
  previews: OriaCoreDesktopWorkspaceSessionState['previewTabs'];
  language: 'zh' | 'en';
  closeTab(tabId: string): void;
}) {
  const { fileKeysByTab, dirtyFileTabIds } = useOriaCoreFileTabDrafts(
    sessionId,
    workspaceRoot,
    previews
  );
  const scope = JSON.stringify([sessionId, workspaceRoot]);
  const [pending, setPending] = useState<{ scope: string; tabIds: string[] } | null>(null);
  useEffect(() => setPending(null), [scope]);
  const requestCloseFileTabs = useCallback(
    (tabIds: string[]) => {
      if (tabIds.some((id) => dirtyFileTabIds.has(id))) {
        setPending({ scope, tabIds });
        return;
      }
      tabIds.forEach((id) => closeTab(id));
    },
    [closeTab, dirtyFileTabIds, scope]
  );

  const fileCloseConfirmation =
    pending?.scope === scope ? (
      <ConfirmDialog
        key={scope}
        danger={false}
        message={
          language === 'zh'
            ? '放弃未保存的修改并关闭此标签页？'
            : 'Discard unsaved changes and close this tab?'
        }
        cancelLabel={language === 'zh' ? '取消' : 'Cancel'}
        confirmLabel={language === 'zh' ? '放弃并关闭' : 'Discard & Close'}
        onCancel={() => setPending(null)}
        onConfirm={() => {
          for (const id of pending.tabIds) {
            const key = fileKeysByTab.get(id);
            if (key) discardOriaCoreFileDraft(key);
            closeTab(id);
          }
          setPending(null);
        }}
      />
    ) : null;
  return { dirtyFileTabIds, requestCloseFileTabs, fileCloseConfirmation };
}
