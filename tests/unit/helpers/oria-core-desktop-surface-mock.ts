// Hermes desktop surface mock 共享形态契约（2026-08-29 收拢）
// 用途：消除 oria-core-profile-handoff-archive-continuation.test.tsx 与
// oria-core-new-conversation-shell.test.tsx 中 useOriaCoreDesktopSurface vi.mock
// 字段集重复；当 useOriaCoreDesktopSurface 新增导出时，单点维护本文件即可。
// 约束：vi.mock 工厂内调用本工厂；overrides 覆盖个别字段（如 openPreview
// 需要引用外部 shellMocks.desktopMocks.openPreview 的场景）。
import { vi } from 'vitest';

export type OriaCoreDesktopSurfaceMock = ReturnType<
  (typeof import('../../../src/modules/oria-shell/hooks/useOriaCoreDesktopSurface'))['useOriaCoreDesktopSurface']
>;

export function createDesktopSurfaceMock(
  overrides: Partial<OriaCoreDesktopSurfaceMock> = {}
): OriaCoreDesktopSurfaceMock {
  return {
    state: { activeView: 'chat', previewTabs: [] },
    tabs: [],
    activeTabId: null,
    agentTerminals: [],
    hidePreview: vi.fn(async () => undefined),
    closePreview: vi.fn(async () => undefined),
    selectView: vi.fn(),
    selectTerminal: vi.fn(),
    closeTerminal: vi.fn(),
    activateTab: vi.fn(),
    closeTab: vi.fn(),
    renameTab: vi.fn(),
    ensurePreviewTab: vi.fn(),
    ensureFilePreviewTab: vi.fn(),
    ensureSideChatTab: vi.fn(),
    openPreview: vi.fn(),
    openArtifactPreview: vi.fn(),
    reloadPreview: vi.fn(),
    bindingError: null,
    surfaceError: null,
    workspaceAvailable: false,
    workspaceReady: false,
    ...overrides,
  } as OriaCoreDesktopSurfaceMock;
}
