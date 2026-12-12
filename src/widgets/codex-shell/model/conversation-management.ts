export function selectVisibleConversations(sessionIds: readonly string[]): Set<string> {
  return new Set(sessionIds);
}

export function toggleConversationSelection(
  selectedSessionIds: ReadonlySet<string>,
  sessionId: string
): Set<string> {
  const next = new Set(selectedSessionIds);
  if (next.has(sessionId)) next.delete(sessionId);
  else next.add(sessionId);
  return next;
}

export function retainConversationSelection(
  selectedSessionIds: ReadonlySet<string>,
  availableSessionIds: readonly string[]
): Set<string> {
  const available = new Set(availableSessionIds);
  const retained = [...selectedSessionIds].filter((sessionId) => available.has(sessionId));
  // R5-1 React bailout（登记册 docs/codex-alignment/2026-08-27-settings-shell-gap-registry.md）：
  // retained 由 selectedSessionIds 过滤而来（子集），当大小相等时两集合必然内容等价——
  // 此时返回入参原引用而非新 Set。SidebarContent 的被动 effect 以 availableSessionIds
  // 为依赖，mock 预览下该引用跨渲染抖动；若此处恒返回新 Set，每次抖动都会
  // setState 新引用 → 新一轮渲染 → 循环（"Maximum update depth exceeded"）。
  // 返回原引用让 React 判定状态未变并 bailout（不渲染 children、不触发后续 effect）。
  if (retained.length === selectedSessionIds.size) {
    return selectedSessionIds as Set<string>;
  }
  return new Set(retained);
}
export interface ConversationSelectionProps {
  isManagingConversations?: boolean;
  selectedSessionIds?: ReadonlySet<string>;
  onToggleConversationSelection?: (sessionId: string) => void;
}
