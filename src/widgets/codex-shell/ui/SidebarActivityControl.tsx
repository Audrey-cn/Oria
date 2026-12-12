// 镜像自 Codex v26.818.41509 · 逻辑重写 / 文案逐字转录
// Codex 参考：侧栏 header 右组第三位 `Bwl` 铃铛按钮 = Activity 视图开关
// （contract §2.1：aria-label 三态 = filterByPriority / .needsAttention /
// turnOffPriorityFilter，aria-pressed=active，ghost/accentSubtle 配色，
// 图标 Pwl/Lwl = 带点铃铛/素铃铛 16×16）。NC 侧保留 Oria Core 计数数据源
// （buildTaskFilterCounts），呈现层按 Codex 重写：数字徽章 → 布尔圆点。
// 图标为 lucide Bell（Codex 私有图标集无法逐字复用，R3 采构型：铃铛 +
// 右上角 currentColor 圆点，圆点几何取自 Pwl path 的子路径
// M11.325 5.3085…（圆心约 13.33,3 · 直径约 2.67/16px）。
import { Bell } from 'lucide-react';
import type { AppSettings } from '../../../types';
import { useSidebarStore } from '../model/useSidebarStore';
import { shellCopy } from './shell.utils';
import { sidebarRail } from './sidebarRail';

interface SidebarActivityControlProps {
  language: AppSettings['language'];
  needsAttention: boolean;
  shortcutLabel: string;
}

export function SidebarActivityControl({
  language,
  needsAttention,
  shortcutLabel,
}: SidebarActivityControlProps) {
  const isActivityMode = useSidebarStore((state) => state.isActivityMode);
  const toggleActivity = useSidebarStore((state) => state.toggleActivity);
  const closeContextMenu = useSidebarStore((state) => state.closeContextMenu);
  const t = shellCopy[language === 'zh' ? 'zh' : 'en'];

  const ariaLabel = isActivityMode
    ? t.turnOffActivityView
    : needsAttention
      ? t.viewActivityNeedsAttention
      : t.viewActivity;

  return (
    <button
      type="button"
      data-sidebar-activity-trigger
      aria-label={ariaLabel}
      aria-pressed={isActivityMode}
      title={`${ariaLabel} · ${shortcutLabel}`}
      onClick={() => {
        closeContextMenu();
        toggleActivity();
      }}
      className={`${sidebarRail.headerIconButton} ${
        isActivityMode ? sidebarRail.headerIconButtonActive : ''
      }`}
    >
      <span className="relative flex h-4 w-4 items-center justify-center" aria-hidden="true">
        <Bell size={16} />
        {needsAttention ? (
          <span
            data-sidebar-activity-dot
            className="absolute left-[11.5px] top-[1.5px] h-[3px] w-[3px] rounded-full bg-current"
          />
        ) : null}
      </span>
    </button>
  );
}
