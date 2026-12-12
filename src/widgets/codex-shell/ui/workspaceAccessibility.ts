import type { WorkspacePlacement } from './workspace-panel.types';

function workspaceControlId(prefix: string, placement: WorkspacePlacement, tabId: string) {
  return `${prefix}-${placement}-${encodeURIComponent(tabId)}`;
}

export function workspaceTabId(placement: WorkspacePlacement, tabId: string) {
  return workspaceControlId('workspace-tab', placement, tabId);
}

export function workspaceTabPanelId(placement: WorkspacePlacement, tabId: string) {
  return workspaceControlId('workspace-tabpanel', placement, tabId);
}
