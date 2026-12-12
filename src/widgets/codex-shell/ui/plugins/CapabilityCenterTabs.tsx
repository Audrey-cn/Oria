export type CapabilityCenterTab = 'plugins' | 'skills' | 'mcp' | 'automations';

interface CapabilityCenterTabsProps {
  activeTab: CapabilityCenterTab;
  language?: string;
  onOpen: (tab: CapabilityCenterTab) => void;
  /** R2 of Codex `hasUnreadActivity` dot (contract §2.2): NC automations with attention status. */
  automationsUnreadActivity?: boolean;
}

export function CapabilityCenterTabs({
  activeTab,
  language = 'en',
  onOpen,
  automationsUnreadActivity = false,
}: CapabilityCenterTabsProps) {
  const isZh = language.toLowerCase().startsWith('zh');
  const tabs: Array<{ id: CapabilityCenterTab; label: string }> = [
    { id: 'plugins', label: isZh ? '插件' : 'Plugins' },
    { id: 'skills', label: isZh ? '技能' : 'Skills' },
    { id: 'mcp', label: 'MCP' },
    { id: 'automations', label: isZh ? '计划任务' : 'Scheduled' },
  ];

  return (
    <nav data-codex-browse-tabs className="no-drag flex items-center gap-1">
      {tabs.map((tab) => {
        const isActive = tab.id === activeTab;
        return (
          <button
            key={tab.id}
            type="button"
            data-codex-browse-tab={tab.id}
            aria-current={isActive ? 'page' : undefined}
            onClick={isActive ? undefined : () => onOpen(tab.id)}
            className={`h-8 rounded-md px-2.5 text-sm font-medium transition-colors ${
              isActive
                ? 'bg-control text-text-100'
                : 'text-text-500 hover:bg-control-hover hover:text-text-100'
            }`}
          >
            {tab.id === 'plugins' && (
              <span className="mr-1 text-text-400">{isZh ? '扩展 ·' : 'Extensions ·'}</span>
            )}
            {tab.id === 'mcp' && (
              <span className="mr-1 text-text-400">{isZh ? '连接 ·' : 'Connections ·'}</span>
            )}
            {tab.id === 'mcp' ? (isZh ? 'MCP 与连接器' : 'MCP & Connectors') : tab.label}
            {tab.id === 'automations' && automationsUnreadActivity ? (
              <span
                aria-hidden
                className="ml-1.5 inline-block h-2 w-2 rounded-full bg-text-info align-middle"
              />
            ) : null}
          </button>
        );
      })}
    </nav>
  );
}
