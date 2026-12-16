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
            ? '点击工具选择服务或添加 API 密钥。开关只控制当前配置能否使用工具，不会发起搜索或测试连接。'
            : 'Open a tool to choose a service or add an API key. Switches control access for this profile without running a search or testing the connection.',
          empty: zh
            ? '当前配置没有可管理的搜索工具。'
            : 'No search tools are available for this profile.',
        }}
      />
    </McpProfileContext.Provider>
  );
}
