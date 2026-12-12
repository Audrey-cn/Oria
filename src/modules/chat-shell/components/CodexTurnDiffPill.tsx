// 镜像自 Codex v26.818.41509 · 逻辑重写 / 文案逐字转录
// CodexTurnDiffPill：进行中回合底部 diff 进度 pill（Codex nk/rk 进行中变体，
// data codex.turn_diff.state=in_progress）。结构/几何/文案按
// docs/codex-alignment/2026-08-24-b8-topbar-contract.md §6.3/§6.4 逐字引用。
//
// R3 重写原因：Codex 用 Radix `Ao` rich tooltip（对齐 center / sideOffset 4）→ 自绘
// （CodexHoverTooltip）；DiffStat 条 `ō` 复用 NC 既有 DiffStatBadge
// （thread output-format 战役已镜像，契约 §2.2 逐字 + animated 数字列）——R1 级复用。
// 文案逐字：`codex.unifiedDiff.filesChanged`（zh 键 = zh-CN 包；en defaultMessage one/other
// 分支在调用点解析 —— NC 无 ICU plural）+ `codex.ui.bulletSeparator`（R1 键）。
//
// 诚实缺口（铁律）：此 pill 按 `diffSummary?.hasChanges` 渲染（活通道，契约 §6.0 第 6 条）。
import { tLang } from '@/shared/i18n';
import { DiffStatBadge } from '../../../widgets/diff-viewer';
import type { DiffSummary } from '../../../entities/run';
import type { ReactNode } from 'react';
import { CodexHoverTooltip } from './CodexHoverTooltip';
import type { CodexPillLanguage } from './CodexPlanProgressPill';

/** nk tooltip 行内展示路径（Codex Im/displayPath，TurnDiffCard 逐字结构）：目录灰 + 基名亮。 */
function DisplayPath({ path }: { path: string }): ReactNode {
  const normalized = path.replace(/\\/g, '/');
  const segments = normalized.split('/').filter(Boolean);
  const base = segments.at(-1) ?? normalized;
  const dir = normalized.slice(0, normalized.length - base.length);
  return (
    <span className="flex min-w-0 flex-1 items-center">
      <span className="min-w-0 truncate text-text-500">{dir}</span>
      <span className="max-w-full shrink-0 truncate text-text-100">{base}</span>
    </span>
  );
}

/** ik：hover tooltip 文件列表（ul: flex max-h-72 min-w-64 ... p-1；行 onClick → 单文件 diff）。 */
export function DiffPillTipContent({
  changes,
  onOpenFile,
}: {
  changes: DiffSummary;
  onOpenFile?: (path: string) => void;
}): ReactNode {
  return (
    <ul className="flex max-h-72 min-w-64 flex-col gap-2 overflow-y-auto p-1">
      {changes.files.map((file) => (
        <li key={`${file.kind}:${file.path}`} className="min-w-0">
          <button
            type="button"
            onClick={() => onOpenFile?.(file.path)}
            className="flex w-full min-w-0 cursor-pointer items-center justify-between gap-4 rounded-sm px-3 py-1.5 text-start text-lg hover:bg-control-hover/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <DisplayPath path={file.path} />{' '}
            <DiffStatBadge
              additions={file.additions ?? 0}
              deletions={file.deletions ?? 0}
              className="shrink-0 text-[15px]"
            />
          </button>
        </li>
      ))}
    </ul>
  );
}

interface CodexTurnDiffPillProps {
  changes: DiffSummary;
  language: CodexPillLanguage;
  /** rk showLeadingSeparator：`·` 前导（仅 plan pill 存在时，Ma 逐字）。 */
  showLeadingSeparator?: boolean;
  /** rk 点击打开：无参 = 全量 changes；带路径 = 单文件 diff（tooltip 行）。 */
  onOpenChanges?: (filePath?: string) => void;
}

export function CodexTurnDiffPill({
  changes,
  language,
  showLeadingSeparator = false,
  onOpenChanges,
}: CodexTurnDiffPillProps): ReactNode {
  // rk：`if (!f.hasChanges) return null` —— 渲染门逐字（契约 §6.5）
  if (!changes.hasChanges) return null;

  const { fileCount } = changes;
  // en defaultMessage one/other 分支在调用点解析（NC 无 ICU plural，TurnDiffCard 先例）：
  const filesChangedLabel =
    language === 'en' && fileCount === 1
      ? '1 file changed'
      : tLang(language, 'codex.unifiedDiff.filesChanged', { fileCount: String(fileCount) });

  return (
    <div className="flex min-w-0 items-center gap-2">
      {showLeadingSeparator && (
        <span aria-hidden="true" className="text-text-300">
          {tLang(language, 'codex.ui.bulletSeparator')}
        </span>
      )}
      <CodexHoverTooltip
        content={<DiffPillTipContent changes={changes} onOpenFile={onOpenChanges} />}
        sideOffset={4}
        contentClassName="flex"
      >
        <button
          type="button"
          onClick={() => onOpenChanges?.()}
          className="flex min-w-0 cursor-pointer items-center gap-1 rounded-sm text-lg text-text-300 hover:text-text-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <span className="truncate">{filesChangedLabel}</span>
          <DiffStatBadge
            additions={changes.additions}
            deletions={changes.deletions}
            animated
            className="text-[15px]"
          />
        </button>
      </CodexHoverTooltip>
    </div>
  );
}
