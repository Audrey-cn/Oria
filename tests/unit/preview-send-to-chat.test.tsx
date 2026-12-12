// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

// Popover 依赖 ResizeObserver —— jsdom 无此 API，注入最小桩。
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', ResizeObserverStub);

import { PreviewToolbar } from '../../src/widgets/detail-panel/ui/tabs/PreviewTabChrome';
import { copy } from '../../src/widgets/detail-panel/ui/tabs/PreviewTab.utils';

function renderToolbar(onSendToChat: () => void) {
  return render(
    createElement(PreviewToolbar, {
      t: copy.en,
      address: 'http://127.0.0.1:4189',
      activePreview: {
        id: 'tab-1',
        title: 'Local app',
        url: 'http://127.0.0.1:4189',
        history: ['http://127.0.0.1:4189'],
        historyIndex: 0,
        status: 'ready',
        isPreview: true,
      },
      activeUrl: 'http://127.0.0.1:4189',
      canGoBack: false,
      canGoForward: false,
      viewport: { id: 'desktop', label: 'Desktop', width: 1280, height: 800, icon: () => null },
      isCommentMode: false,
      hasPendingComments: false,
      isToolsOpen: true,
      isViewportMenuOpen: false,
      isDeviceToolbarVisible: false,
      isFloatingComposerVisible: false,
      zoomLevel: 1,
      browserCapabilities: null,
      capabilitySummary: '',
      toolsButtonRef: { current: null },
      viewportButtonRef: { current: null },
      setAddress: () => undefined,
      setIsToolsOpen: () => undefined,
      setIsViewportMenuOpen: () => undefined,
      onBackForward: () => undefined,
      onReload: () => undefined,
      onOpen: () => undefined,
      onNavigate: () => undefined,
      onViewport: () => undefined,
      onCapture: () => undefined,
      onCopyScreenshot: () => undefined,
      onAnnotationToggle: () => undefined,
      onClearComments: () => undefined,
      onAssets: () => undefined,
      onVisibility: () => undefined,
      onOpenExternal: () => undefined,
      onSendToChat: onSendToChat,
      onToggleDeviceToolbar: () => undefined,
      onToggleFloatingComposer: () => undefined,
      onZoom: () => undefined,
    })
  );
}

describe('PreviewToolbar send-to-chat', () => {
  it('invokes the send-to-chat callback from the browser-options menu（2026-08-28 工具栏 Codex 对齐）', () => {
    const onSendToChat = vi.fn();
    renderToolbar(onSendToChat);

    const item = screen.getByText('Send to chat').closest('button')!;
    fireEvent.click(item);
    expect(onSendToChat).toHaveBeenCalledTimes(1);
  });
});
