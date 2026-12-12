// 镜像自 Codex v26.818.41509 · 逻辑重写 / 文案逐字转录
// CodexInProgressPillRow：进行中回合底部固定内容行锚点（Codex `Ma`，
// `[data-in-progress-fixed-content]`）。结构/几何按
// docs/codex-alignment/2026-08-24-b8-topbar-contract.md §6.3/§6.4 逐字引用。
//
// R3 重写原因：Codex 行生于 turn portal 容器（createPortal）+ framer-motion 入场；
// NC 行即生于 live turn 文章内（无 portal 需求）、代码库无 framer-motion 约定 →
// Tailwind 类 + animate-menu-enter 值级（Codex 0.15s fade 逐字值级）；几何逐字。
// 子顺序 [plan pill, diff pill] 固定；diff pill 的 `·` 前导仅在 plan pill 存在时（Ma 逐字）。
// 渲染门（契约 §6.5）：plan pill 仅当 live turn 存在 `block.steps?.length`；
// diff pill 仅当 `diffSummary?.hasChanges`。宿主未发 plan → todo pill 不渲染（缺口标注 §6.0）。
import {
  resolveWorkbenchSteps,
  type DiffSummary,
  type WorkbenchStep,
  type RunBlock,
} from '../../../entities/run';
import type { ReactNode } from 'react';
import { CodexPlanProgressPill, type CodexPillLanguage } from './CodexPlanProgressPill';
import { CodexTurnDiffPill } from './CodexTurnDiffPill';

/** Resolve the latest live checklist, including plan-writing tool calls. */
export function planStepsFromRunBlocks(blocks: readonly RunBlock[]): readonly WorkbenchStep[] {
  return resolveWorkbenchSteps(undefined, blocks);
}

/** 取最后一个 hasChanges 的 diffSummary（diff 通道为活通道，契约 §6.0 第 6 条）。 */
export function diffSummaryFromRunBlocks(blocks: readonly RunBlock[]): DiffSummary | undefined {
  for (let index = blocks.length - 1; index >= 0; index--) {
    const diff = blocks[index]?.diffSummary;
    if (diff?.hasChanges) return diff;
  }
  return undefined;
}

interface CodexInProgressPillRowProps {
  runBlocks: readonly RunBlock[];
  language: CodexPillLanguage;
  /** vO isComplete：回合完成 → donut 100（live 进行中为 false）。 */
  isComplete?: boolean;
  /** Ma donutAnimateOnMountDelayMs = 150ms（契约 §6.4）。 */
  delayMount?: boolean;
  /** The persistent steps card already owns the checklist summary. */
  showPlan?: boolean;
  onOpenChanges?: (filePath?: string) => void;
}

export function CodexInProgressPillRow({
  runBlocks,
  language,
  isComplete = false,
  delayMount = false,
  showPlan = true,
  onOpenChanges,
}: CodexInProgressPillRowProps): ReactNode {
  const steps = showPlan ? planStepsFromRunBlocks(runBlocks) : [];
  const diff = diffSummaryFromRunBlocks(runBlocks);

  // 渲染门（契约 §6.5）：两者皆空（宿主未发 plan / 无 changes）→ 整行不渲染
  if (steps.length === 0 && !diff) return null;

  return (
    <div className="relative h-8" data-in-progress-fixed-content>
      <div className="animate-menu-enter absolute inset-x-0 bottom-1 flex min-h-7 items-center justify-center gap-2 pb-1">
        {steps.length > 0 && (
          <CodexPlanProgressPill
            steps={steps}
            language={language}
            isComplete={isComplete}
            donutAnimateOnMountDelayMs={delayMount ? 150 : 0}
          />
        )}
        {diff && (
          <CodexTurnDiffPill
            changes={diff}
            language={language}
            showLeadingSeparator={steps.length > 0}
            onOpenChanges={onOpenChanges}
          />
        )}
      </div>
    </div>
  );
}
