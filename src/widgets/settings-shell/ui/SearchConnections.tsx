import { McpProfileContext } from '../../../shared/lib/mcpProfile';
import { ToolsetsSettingsSection } from './ToolsetsSettingsSection';

export function SearchConnections({
  language,
  profile,
}: {
  language: 'zh' | 'en';
  profile: string | null;
}) {
  const zh = language === 'zh';
  return (
    <McpProfileContext.Provider value={profile}>
      <ToolsetsSettingsSection
        language={language}
        searchOnly={{
          title: zh ? '搜索服务' : 'Search tools',
          description: zh
            ? '为当前配置选择搜索工具。点击工具查看提供方和凭据要求。启用开关不会发起搜索或验证连接。'
            : 'Choose search tools for this profile. Open a tool for providers and credential requirements. Enabling it does not run a search or test the connection.',
          empty: zh
            ? '当前配置没有可管理的搜索工具。'
            : 'No search tools are available for this profile.',
        }}
      />
    </McpProfileContext.Provider>
  );
}
