import { lazy, Suspense, useEffect, useState } from 'react';
import { BotGlassModal } from '../../bot-shell';

const BrowserTab = lazy(() =>
  import('./OriaCoreBrowserTab').then(({ OriaCoreBrowserTab }) => ({ default: OriaCoreBrowserTab }))
);

/** A draft or a narrow workbench has no chat tab to own the page. Keep its
 * native view temporary while using the same persistent browser partition. */
export function WorkspaceSitePreview({
  home,
  language,
  onClose,
}: {
  home: string;
  language: 'zh' | 'en';
  onClose: () => void;
}) {
  const [tabId] = useState(() => crypto.randomUUID());
  useEffect(() => {
    const scopeId = 'oria-core-preview:connector-site:' + tabId;
    return () => {
      void window.electronAPI?.browserView?.close?.({ scopeId }).catch(() => {});
    };
  }, [tabId]);
  return (
    <BotGlassModal
      title={language === 'zh' ? '内置浏览器' : 'Built-in browser'}
      className="bot-project-web-preview"
      onClose={onClose}
    >
      <div className="bot-project-web-preview-frame">
        <Suspense fallback={<p>{language === 'zh' ? '正在加载网页…' : 'Loading page…'}</p>}>
          <BrowserTab
            sessionId="connector-site"
            tabId={tabId}
            language={language}
            target={{ kind: 'url', source: 'browser', label: home, url: home }}
          />
        </Suspense>
      </div>
    </BotGlassModal>
  );
}
