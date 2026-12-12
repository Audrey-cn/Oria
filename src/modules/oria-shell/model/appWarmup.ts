import { isMainWorkspaceWindow } from '../../../shared/lib/workspaceWindow';
import { preloadDefaultCompanionConfig, useBotShellMode } from '../../bot-shell';
import { loadMessageList, preloadSettingsPanel } from '../../chat-shell';
import { precheckBoundRemoteHosts } from '../../../shared/lib/remoteHostPrecheckCache';
import {
  preloadChatSearchPalette,
  preloadCodexRunLogModal,
  preloadDesktopWorkspace,
  preloadForkDialog,
  preloadProfileHandoffDialog,
} from '../components/renderOriaCoreShellFrame';
import { requestSettingsSubsectionWarmup } from '../components/renderOriaCoreSettingsOverlay';

export const preloadMemoryStarmap = () =>
  import('../../../widgets/memory-starmap').then(({ MemoryStarmapWorkspace }) => ({
    default: MemoryStarmapWorkspace,
  }));

// Start code-only imports while the kernel is still starting. The foreground
// path owns errors and can retry. A failed optional chunk never gates launch.
function warm(loaders: Array<() => unknown>) {
  return Promise.allSettled(loaders.map((load) => Promise.resolve().then(load)));
}

export function prepareWorkspaceCode() {
  if (!isMainWorkspaceWindow()) return warm([loadMessageList]);
  const primary = warm([
    loadMessageList,
    useBotShellMode.preload,
    preloadDesktopWorkspace,
    preloadSettingsPanel,
  ]);
  void warm([
    requestSettingsSubsectionWarmup,
    preloadMemoryStarmap,
    preloadChatSearchPalette,
    preloadProfileHandoffDialog,
    preloadForkDialog,
    preloadCodexRunLogModal,
    () => import('../components/OriaCoreBrowserTab'),
    () => import('../../../widgets/terminal'),
  ]);
  return primary;
}

// Only the mounted shell may initiate data reads. The microtask gives a
// StrictMode cleanup or a synchronous navigation a chance to cancel first.
export function scheduleOriaAppWarmup() {
  if (!isMainWorkspaceWindow()) return;
  let cancelled = false;
  queueMicrotask(() => {
    if (!cancelled) void warm([preloadDefaultCompanionConfig, precheckBoundRemoteHosts]);
  });
  return () => {
    cancelled = true;
  };
}

export function scheduleRecentSessionHistoryWarmup(
  prefetch: (signal: AbortSignal) => Promise<void>
) {
  if (!isMainWorkspaceWindow()) return;
  const controller = new AbortController();
  void warm([() => !controller.signal.aborted && prefetch(controller.signal)]);
  return () => controller.abort();
}
