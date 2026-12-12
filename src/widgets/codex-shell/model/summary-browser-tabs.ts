/**
 * 浏览器标签页 section 的数据契约（D 批）。
 * 数据源 = workspace 预览类标签（hermes kind 'preview'，即浏览器类标签），
 * 非真实 Chrome 扩展（第二档三方集成）；行点击经 activateWorkspaceTab 聚焦。
 */
export interface SummaryBrowserTab {
  id: string;
  title: string;
  url?: string;
}
