import { createRoot, type Root } from 'react-dom/client';

import { ChatShellSettingsOverlay } from '../../../src/modules/chat-shell/components/ChatShellOverlays';
import { useAppStore } from '../../../src/stores/useAppStore';

let root: Root | null = null;

export function mountCompatibilitySettingsHarness(language: 'en' | 'zh' = 'zh') {
  root?.unmount();
  document.querySelector('[data-compatibility-settings-harness]')?.remove();

  const host = document.createElement('div');
  host.dataset.compatibilitySettingsHarness = 'true';
  document.body.append(host);
  root = createRoot(host);
  root.render(
    <ChatShellSettingsOverlay
      isOpen
      settings={{ ...useAppStore.getState().settings, language, theme: 'dark' }}
      initialSection="models"
      onClose={() => undefined}
      onUpdate={() => undefined}
    />
  );
}
