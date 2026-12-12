import { lazy, Suspense, useEffect, useState } from 'react';
import { X } from 'lucide-react';
import {
  companionEndpointKey,
  type CompanionScreenStatus,
} from '../../../../electron/shared/companion-screen';
import { loadWorkspaceActivityBrowser } from '../../oria-shell';
import { WorkspaceTakeoverPiPSlot } from '../../../widgets/detail-panel';
import { CompanionDesktopPreview, useComputerWindowOpen } from './BotDesktopViewport';
import type { BotLanguage } from '../model/types';
import { useBotComputer } from './BotEnvironmentCard';
import { isCompanionScreenUrl } from '../model/companionScreenUrl';

const BrowserTab = lazy(loadWorkspaceActivityBrowser);
type Session = Extract<CompanionScreenStatus, { state: 'connected' }>;

export function CompanionPiPFrame({
  endpointKey,
  language,
}: {
  endpointKey: string;
  language: BotLanguage;
}) {
  const [session, setSession] = useState<Session>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const status = await window.electronAPI?.sandbox?.companionScreenStatus?.();
        if (
          status?.state !== 'connected' ||
          companionEndpointKey(status) !== endpointKey ||
          !isCompanionScreenUrl(status.wsUrl)
        )
          throw new Error();
        if (live) setSession(status);
      } catch {
        if (live) setFailed(true);
      }
    })();
    return () => {
      live = false;
    };
  }, [endpointKey]);
  if (failed)
    return (
      <span role="status">{language === 'zh' ? '请展开以重新连接' : 'Expand to reconnect'}</span>
    );
  return (
    session && (
      <CompanionDesktopPreview
        language={language}
        session={session}
        onScreenError={() => setFailed(true)}
        onCredentialsRequired={() => setFailed(true)}
      />
    )
  );
}

/** Keep a running Bot's inspected Workbench session attached to its own endpoint. */
export function WorkbenchCompanionActivity({
  profile,
  name,
  language,
}: {
  profile: string | null;
  name: string;
  language: BotLanguage;
}) {
  useBotComputer({ profile, botName: name, language, botRunning: true }, true, false);
  return null;
}

export function BotWorkspacePiP({
  sessionId,
  language,
  onInterrupt,
  openDrawer,
}: {
  sessionId: string;
  language: BotLanguage;
  onInterrupt: () => Promise<unknown>;
  openDrawer: () => void;
}) {
  const [url, setUrl] = useState<string>();
  const scopeId = `oria-core-preview:${sessionId}:bot-activity-browser`;
  const computerOpen = useComputerWindowOpen();
  const browserOpen = !!url;
  useEffect(() => {
    if (!browserOpen) return;
    return () => {
      void window.electronAPI?.browserView?.close?.({ scopeId }).catch(() => {});
    };
  }, [browserOpen, scopeId]);

  const pip = (
    <WorkspaceTakeoverPiPSlot
      language={language}
      isRightPanelExpanded={browserOpen}
      statusPill={browserOpen}
      onClosePanel={() => setUrl(undefined)}
      onOpenBrowser={(next) => {
        setUrl(next);
        return scopeId;
      }}
      onInterrupt={onInterrupt}
      onExpandDesktop={openDrawer}
      onDismissDesktop={openDrawer}
      hideDesktop={computerOpen !== false}
      desktopPreview={(endpointKey) => (
        <CompanionPiPFrame key={endpointKey} endpointKey={endpointKey} language={language} />
      )}
    />
  );
  if (!url) return pip;
  return (
    <aside
      aria-label={language === 'zh' ? '浏览器' : 'Browser'}
      className="flex h-full w-2/5 min-w-0 flex-col border-l border-border-default bg-panel"
    >
      <header className="flex items-center justify-between gap-2 px-3 py-2">
        {pip}
        <button
          type="button"
          className="ml-auto"
          aria-label={language === 'zh' ? '关闭浏览器' : 'Close browser'}
          onClick={() => setUrl(undefined)}
        >
          <X size={16} />
        </button>
      </header>
      <Suspense fallback={null}>
        <BrowserTab
          sessionId={sessionId}
          tabId="bot-activity-browser"
          language={language}
          target={{ kind: 'url', source: 'browser', label: url, url }}
        />
      </Suspense>
    </aside>
  );
}
