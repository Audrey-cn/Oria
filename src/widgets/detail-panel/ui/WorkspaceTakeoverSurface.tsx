import { createContext, useContext, useState, type ReactNode } from 'react';
import { useWorkspaceTakeover } from '../model/useWorkspaceTakeover';
import { WorkspacePiPWidget } from './WorkspacePiPWidget';
import { WorkspacePiPStatusPill } from './WorkspacePiPStatusPill';

type Takeover = ReturnType<typeof useWorkspaceTakeover>;
const Context = createContext<Takeover | null>(null);

function ActivityProvider({ children }: { children: ReactNode }) {
  const activity = useWorkspaceTakeover();
  return <Context.Provider value={activity}>{children}</Context.Provider>;
}

export function WorkspaceTakeoverProvider({ children }: { children: ReactNode }) {
  const existing = useContext(Context);
  return existing ? children : <ActivityProvider>{children}</ActivityProvider>;
}

type Props = {
  language: 'zh' | 'en';
  isRightPanelExpanded: boolean;
  onOpenBrowser: (url: string) => string | undefined;
  onInterrupt: () => Promise<unknown> | void;
  onExpandDesktop?: () => void;
  onDismissDesktop?: () => void;
  onClosePanel?: () => void;
  desktopPreview?: (endpointKey: string) => ReactNode;
  statusPill?: boolean;
  hideDesktop?: boolean;
};

export function WorkspaceTakeoverPiPSlot({
  language,
  isRightPanelExpanded,
  onOpenBrowser,
  onInterrupt,
  onClosePanel,
  onExpandDesktop,
  onDismissDesktop,
  desktopPreview,
  statusPill,
  hideDesktop,
}: Props) {
  const takeover = useContext(Context);
  const [error, setError] = useState('');
  if (!takeover?.active || !takeover.source || (hideDesktop && takeover.source === 'cua-desktop'))
    return null;
  const { source } = takeover;
  const restoreDrawer = source === 'cua-desktop' ? onDismissDesktop : undefined;
  const showError = () =>
    setError(language === 'zh' ? '操作未完成，请重试。' : 'Action failed. Try again.');
  const open = async (control: boolean) => {
    setError('');
    try {
      if (source === 'cua-desktop') {
        // Main-window IPC opens the VNC viewer with the requested lease mode.
        const openWindow = window.electronAPI?.sandbox?.computerWindowOpen;
        if (openWindow) {
          const status = await openWindow({
            takeover: control,
            language,
            title: takeover.title ?? takeover.targetLabel,
          });
          if (!status.open || (control && !status.takeover)) throw new Error();
        } else onExpandDesktop?.();
        return;
      }
      const url = takeover.url || takeover.frameUrl || 'about:blank';
      const scopeId = onOpenBrowser(url);
      if (!scopeId) throw new Error();
      if (!control) return;
      // The main process grants control only to an existing, sender-owned
      // browser view. Opening the same URL/scope as the panel is idempotent.
      const opened = await window.electronAPI?.browserView?.open({ scopeId, url });
      if (!opened?.ok) throw new Error();
      const result = await window.electronAPI?.browser?.takeOver?.({ scopeId });
      if (!result?.ok) throw new Error();
    } catch {
      showError();
    }
  };
  const stop = async () => {
    setError('');
    try {
      const [receipt, result] = await Promise.all([
        (async () => onInterrupt())(),
        window.electronAPI?.computerUse?.stop?.(),
      ]);
      if (
        result?.ok === false ||
        receipt === false ||
        (typeof receipt === 'object' &&
          receipt !== null &&
          'accepted' in receipt &&
          !receipt.accepted)
      )
        throw new Error();
      takeover.clear();
    } catch {
      showError();
    }
  };
  return (
    <>
      {statusPill ? (
        <WorkspacePiPStatusPill
          active
          source={source}
          targetLabel={takeover.targetLabel}
          language={language}
          onToggleExpanded={
            isRightPanelExpanded && onClosePanel ? onClosePanel : () => void open(false)
          }
          onEmergencyStop={() => void stop()}
        />
      ) : (
        <WorkspacePiPWidget
          active
          source={source}
          targetLabel={takeover.targetLabel}
          thumbnailDataUrl={takeover.thumbnailDataUrl}
          actionLabel={takeover.actionLabel}
          desktopPreview={
            source === 'cua-desktop' && takeover.endpointKey
              ? desktopPreview?.(takeover.endpointKey)
              : undefined
          }
          cursor={takeover.cursor}
          language={language}
          isRightPanelExpanded={isRightPanelExpanded}
          manual={takeover.manual}
          onDismiss={
            takeover.manual || restoreDrawer
              ? () => {
                  takeover.clear();
                  restoreDrawer?.();
                }
              : undefined
          }
          previewOnly={takeover.running === false}
          autoPipEnabled={takeover.autoPipEnabled}
          onToggleAutoPip={takeover.setAutoPipEnabled}
          onExpand={() => void open(false)}
          onTakeOver={() => void open(true)}
          onEmergencyStop={() => void stop()}
        />
      )}
      {error && (
        <span role="alert" className="fixed bottom-2 right-6 text-xs text-danger">
          {error}
        </span>
      )}
    </>
  );
}
