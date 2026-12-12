// 镜像自 Codex v26.818.41509 · 逻辑重写 / 文案逐字转录
// 内联 subagent-activity 活动条（B3-2）：Codex 侧无源码形态（minified bundle 无 sourcemap），
// 按事件流状态机（开始/思考/工具/完成 → 组标签 4 态）提取结构后重写。
import { useState } from 'react';
import { avatarInitial, avatarStyle } from '../../../widgets/codex-shell';

export type SubagentActivityChipStatus =
  'active' | 'updated' | 'done' | 'interrupted' | 'error' | 'timeout';

export interface SubagentActivityChipItem {
  id: string;
  displayName: string;
  status: SubagentActivityChipStatus;
}

export interface SubagentActivityChipGroup {
  items: SubagentActivityChipItem[];
}

export interface SubagentActivityMessageGroup extends SubagentActivityChipGroup {
  anchorMessageId: string;
}

interface SubagentActivityChipsCopy {
  defaultName: string;
  fallbackName(index: number): string;
  startedWorking: string;
  updated: string;
  interrupted: string;
  failed: string;
  timedOut: string;
  finished: string;
  others(count: number): string;
  openSubagent(displayName: string): string;
}

const MAX_INLINE_CHIPS = 3;

export const subagentActivityCopy: Record<'zh' | 'en', SubagentActivityChipsCopy> = {
  zh: {
    defaultName: '智能体',
    fallbackName: (index) => `子代理 #${index}`,
    startedWorking: '已开始工作',
    updated: '已更新',
    interrupted: '已中断',
    failed: '失败',
    timedOut: '超时',
    finished: '已完成',
    others: (count) => `及其他 ${count} 个子智能体`,
    openSubagent: (displayName) => `打开子智能体 ${displayName}`,
  },
  en: {
    defaultName: 'Agent',
    fallbackName: (index) => `Subagent #${index}`,
    startedWorking: 'started working',
    updated: 'updated',
    interrupted: 'interrupted',
    failed: 'failed',
    timedOut: 'timed out',
    finished: 'finished',
    others: (count) => (count === 1 ? 'and 1 other subagent' : `and ${count} other subagents`),
    openSubagent: (displayName) => `Open ${displayName} subagent`,
  },
};

export function subagentActivityGroupLabel(
  items: SubagentActivityChipItem[],
  copy: SubagentActivityChipsCopy
): string {
  if (items.some((item) => item.status === 'error')) return copy.failed;
  if (items.some((item) => item.status === 'timeout')) return copy.timedOut;
  if (items.some((item) => item.status === 'interrupted')) return copy.interrupted;
  if (items.some((item) => item.status === 'updated')) return copy.updated;
  if (items.length > 0 && items.every((item) => item.status === 'done')) return copy.finished;
  return copy.startedWorking;
}

// Issue #10: raw JSON/code/file-path dumps must never surface as chip names.
function isCleanSubagentName(trimmedName: string): boolean {
  return (
    trimmedName.length <= 40 &&
    !/[\n\r{}[\]"`]/.test(trimmedName) &&
    !/^(?:\/|~\/|\.{1,2}\/|[A-Za-z]:[\\/])/.test(trimmedName)
  );
}

interface SubagentActivityChipsProps {
  groups: SubagentActivityChipGroup[];
  language: 'zh' | 'en';
  onOpenSubagent?: (id: string, displayName: string) => void;
}

export function SubagentActivityChips({
  groups,
  language,
  onOpenSubagent,
}: SubagentActivityChipsProps) {
  return (
    <div data-subagent-activity-groups className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {groups.map((group, groupIndex) => {
        return (
          <ActivityGroup
            key={group.items[0]?.id ?? groupIndex}
            group={group}
            language={language}
            onOpenSubagent={onOpenSubagent}
          />
        );
      })}
    </div>
  );
}

const priority: Record<SubagentActivityChipStatus, number> = {
  error: 0,
  timeout: 0,
  interrupted: 0,
  active: 1,
  updated: 1,
  done: 2,
};

function ActivityGroup({
  group,
  language,
  onOpenSubagent,
}: Omit<SubagentActivityChipsProps, 'groups'> & { group: SubagentActivityChipGroup }) {
  const [expanded, setExpanded] = useState(false);
  const copy = subagentActivityCopy[language];
  const ordered = group.items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => priority[a.item.status] - priority[b.item.status]);
  const visibleItems = expanded ? ordered : ordered.slice(0, MAX_INLINE_CHIPS);
  const hiddenCount = ordered.length - MAX_INLINE_CHIPS;
  return (
    <div
      data-subagent-activity-group
      data-subagent-activity-status={
        group.items.some((item) => ['error', 'timeout', 'interrupted'].includes(item.status))
          ? 'needs-attention'
          : group.items.every((item) => item.status === 'done')
            ? 'finished'
            : 'running'
      }
      className="flex min-w-0 flex-wrap items-center gap-1"
    >
      {visibleItems.map(({ item, index: itemIndex }) => {
        const trimmedName = item.displayName.trim();
        const label = !trimmedName
          ? copy.defaultName
          : isCleanSubagentName(trimmedName)
            ? trimmedName
            : copy.fallbackName(itemIndex + 1);
        const chip = (
          <span className="flex min-w-0 items-center gap-1">
            <span
              aria-hidden="true"
              className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full text-[11px] font-medium"
              style={avatarStyle(item.id)}
            >
              {avatarInitial(label)}
            </span>
            <span className="truncate">{label}</span>
          </span>
        );
        return onOpenSubagent ? (
          <button
            key={item.id}
            type="button"
            data-subagent-activity-chip={item.id}
            aria-label={copy.openSubagent(label)}
            onClick={() => onOpenSubagent(item.id, label)}
            className="inline-flex max-w-[200px] items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] text-text-500 transition-colors hover:bg-control/25 hover:text-text-300"
          >
            {chip}
          </button>
        ) : (
          <span
            key={item.id}
            data-subagent-activity-chip={item.id}
            className="inline-flex max-w-[200px] items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] text-text-500"
          >
            {chip}
          </span>
        );
      })}
      {hiddenCount > 0 && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className="whitespace-nowrap rounded px-1 text-[10px] text-text-400 hover:bg-control-hover focus-visible:outline-accent-ring"
        >
          {expanded ? (language === 'zh' ? '收起' : 'Show fewer') : copy.others(hiddenCount)}
        </button>
      )}
      <span className="whitespace-nowrap text-[10px] text-text-500">
        {subagentActivityGroupLabel(group.items, copy)}
      </span>
    </div>
  );
}
