import { useContext } from 'react';
import { PanelLeft } from 'lucide-react';
import { GatewayStatusDot } from '../../../widgets/codex-shell';
import { botStrings } from '../model/strings';
import type { BotLanguage } from '../model/types';
import { BotGatewayStatusContext } from './BotOrb';

/** Empty conversations retain the same window controls as populated panes. */
export function BotEmptyPaneHeader({
  language,
  sidebarCollapsed,
  onExpandSidebar,
}: {
  language: BotLanguage;
  sidebarCollapsed: boolean;
  onExpandSidebar?: () => void;
}) {
  const t = botStrings(language);
  const gatewayStatus = useContext(BotGatewayStatusContext);
  return (
    <header className="bot-header">
      <div
        className="bot-header-expand"
        data-visible={sidebarCollapsed && !!onExpandSidebar}
        aria-hidden={!sidebarCollapsed || !onExpandSidebar}
      >
        {sidebarCollapsed && onExpandSidebar && (
          <button
            type="button"
            data-bot-sidebar-toggle
            aria-label={t.expandSidebar}
            title={t.expandSidebar}
            aria-expanded={false}
            onClick={onExpandSidebar}
            className="bot-icon-button no-drag"
          >
            <PanelLeft size={16} aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="bot-header-actions">
        {gatewayStatus !== 'ready' && <GatewayStatusDot language={language} />}
      </div>
    </header>
  );
}
