export type { OriaCoreBrowserTabProps } from './components/OriaCoreBrowserTab';
export { formatOriaCoreDesktopError } from './hooks/oriaCoreDesktopErrorFormatting';
export * from './hooks/useOriaCoreModelCatalog';
export * from './model/oriaCoreModelCatalog';

export function loadOriaCoreChatShell() {
  return import('./components/OriaCoreChatShell').then((module) => ({
    default: module.OriaCoreChatShell,
  }));
}

export function loadWorkspaceActivityBrowser() {
  return import('./components/OriaCoreBrowserTab').then(({ OriaCoreBrowserTab }) => ({
    default: OriaCoreBrowserTab,
  }));
}

export function loadRpeProposalReviews() {
  return import('./components/RpeProposalReviews');
}
