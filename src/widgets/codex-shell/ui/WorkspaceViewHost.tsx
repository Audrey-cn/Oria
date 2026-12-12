import type { ReactNode } from 'react';
import type { WorkspaceTabInstance } from '../model/workspace-tab-controller';
import { workspaceTabId, workspaceTabPanelId } from './workspaceAccessibility';
import type { WorkspacePlacement } from './workspace-panel.types';

interface WorkspaceViewHostProps {
  placement: WorkspacePlacement;
  activeTabId: string | null;
  mountedViews: WorkspaceTabInstance[];
  shouldShowWorkspaceHome: boolean;
  workspaceHome: ReactNode;
  renderWorkspaceView: (tab: WorkspaceTabInstance) => ReactNode;
}

export function WorkspaceViewHost({
  placement,
  activeTabId,
  mountedViews,
  shouldShowWorkspaceHome,
  workspaceHome,
  renderWorkspaceView,
}: WorkspaceViewHostProps) {
  return (
    <div className="relative min-h-0 flex-1 overflow-hidden">
      {shouldShowWorkspaceHome
        ? workspaceHome
        : mountedViews.map((tab) => (
            <div
              key={tab.id}
              id={workspaceTabPanelId(placement, tab.id)}
              role="tabpanel"
              aria-labelledby={workspaceTabId(placement, tab.id)}
              tabIndex={0}
              hidden={tab.id !== activeTabId}
              className={
                tab.id === activeTabId
                  ? 'relative flex h-full min-h-0 w-full flex-col overflow-hidden p-2'
                  : 'hidden h-full min-h-0 w-full flex-col'
              }
              data-app-shell-tab-panel={tab.id}
            >
              {renderWorkspaceView(tab)}
            </div>
          ))}
    </div>
  );
}
