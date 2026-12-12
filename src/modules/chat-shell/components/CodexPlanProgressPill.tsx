// 镜像自 Codex v26.818.41509 · 逻辑重写 / 文案逐字转录
// CodexPlanProgressPill：进行中回合底部 todo plan 进度 pill（Codex vO/_O/be/yps 组合，
// data-* 结构见 subagent-activity-chip-group chunk）。结构/几何/文案按
// docs/codex-alignment/2026-08-24-b8-topbar-contract.md §6.3/§6.4 逐字引用。
//
// R3 重写原因：Codex 用 Radix `Ao` rich tooltip + 私有 donut 原语（minified bundle 无源码形态）
// → SVG 自绘（geometry 逐字）+ 自绘 hover tooltip（CodexHoverTooltip）；status 图标为
// Codex 私有图标集（OO：vu/Ki/$s 为跨 chunk minified 名，无 path 数据）→ 按行为映射
// lucide Circle/LoaderCircle/CheckCircle2（PlanSteps.tsx 先例，R3）。
// 文案逐字转录：`codex.todoPlan.pillProgress`（zh 键 = zh-CN 包，en = defaultMessage）。
//
// 诚实缺口（铁律：不得假绑定）：plan 数据 = Oria Core 宿主 turn_item 声明通道
// （契约 §6.0 证据链第 4 条：TURN_ITEM_TYPES 白名单声而未发）→ 宿主未发前
// 本组件不渲染（渲染门：steps?.length > 0，见 CodexInProgressPillRow）。
import { tLang } from '@/shared/i18n';
import { CheckCircle2, Circle, LoaderCircle, Minus, XCircle } from 'lucide-react';
import type { WorkbenchStep } from '../../../entities/run';
import type { ReactNode } from 'react';
import { CodexHoverTooltip } from './CodexHoverTooltip';

export type CodexPillLanguage = 'zh' | 'en';

/** Codex be/yps: 12px donut（geometry 逐字，契约 §6.4）。 */
export function CodexPlanDonut({
  percent,
  animateOnMount = false,
  animateOnMountDelayMs = 0,
  className = '',
}: {
  percent: number;
  animateOnMount?: boolean;
  animateOnMountDelayMs?: number;
  className?: string;
}): ReactNode {
  const clamped = Math.min(100, Math.max(0, percent));
  return (
    <svg viewBox="0 0 12 12" aria-hidden="true" className={`size-3 shrink-0 ${className}`}>
      {/* 轨道：线帽/透明度逐字（opacity 0.16） */}
      <circle
        cx="6"
        cy="6"
        r="5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeOpacity={0.16}
      />
      {/* 进度弧：pathLength=100 / dasharray=100 / offset=100-percent / rotate(-90) / 线帽 round；
          percent=0 → 整弧 opacity 0；挂载填充动画 = Codex _progression-donut-fill 值级
         （index.css:plan-donut-fill），代码库无 framer-motion 约定。 */}
      <circle
        cx="6"
        cy="6"
        r="5"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        pathLength={100}
        strokeDasharray="100"
        strokeDashoffset={100 - clamped}
        transform="rotate(-90 6 6)"
        className={clamped <= 0 ? 'opacity-0' : animateOnMount ? 'plan-donut-fill' : undefined}
        style={
          animateOnMount && animateOnMountDelayMs > 0
            ? { animationDelay: `${animateOnMountDelayMs}ms` }
            : undefined
        }
      />
    </svg>
  );
}

/**
 * OO：pill tooltip 行前导状态图标（16px 槽 + 图标 16px；Ki 静态无旋转 —— Codex 逐字）。
 * Codex 枚举仅 pending/in_progress/completed（OO switch 无 default 分支）；
 * failed 为 NC PlanStep 特有态（契约 §6.5 映射 status=error → failed）→ XCircle 单列（R3 附加值）。
 */
function PlanStepStatusIcon({ step }: { step: WorkbenchStep }): ReactNode {
  const icon = step.failed ? (
    <XCircle className="size-4 shrink-0 text-danger" />
  ) : step.skipped ? (
    <Minus className="size-4 shrink-0 text-text-500" />
  ) : step.completed ? (
    <CheckCircle2 className="size-4 shrink-0 text-text-500" />
  ) : step.inProgress ? (
    <LoaderCircle className="size-4 shrink-0" />
  ) : (
    <Circle className="size-4 shrink-0" />
  );
  return (
    <span className="flex size-4 shrink-0 items-center justify-center overflow-hidden">{icon}</span>
  );
}

/** vO：percent 公式 / 当前步规则 / 空 plan 圆点 —— 逐字（契约 §6.4）。 */
export function planProgressFromSteps(
  steps: readonly WorkbenchStep[],
  isComplete: boolean
): { percent: number; currentIndex: number } {
  const firstInProgress = steps.findIndex((step) => step.inProgress);
  const firstIncomplete = steps.findIndex((step) => !step.completed);
  const currentIndex =
    firstInProgress >= 0
      ? firstInProgress
      : firstIncomplete >= 0
        ? firstIncomplete
        : steps.length - 1;
  const completed = steps.filter((step) => step.completed && !step.failed && !step.skipped).length;
  const percent = isComplete ? 100 : (completed / steps.length) * 100;
  return { percent, currentIndex };
}

/** SO/CO：hover tooltip 内容（行 = OO 图标 + 状态文本，完成态 text-tertiary，逐字 §6.3）。 */
export function PlanProgressTipContent({ steps }: { steps: readonly WorkbenchStep[] }): ReactNode {
  return (
    <div className="flex max-h-[calc(100vh-16px)] min-h-0 max-w-80 flex-1 flex-col overflow-hidden rounded-xl">
      <div className="vertical-scroll-fade-mask flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-2 py-2 [--edge-fade-distance:1rem]">
        {steps.map((step, index) => (
          <div key={`${step.id}:${index}`} className="flex max-w-80 min-w-0 items-start gap-2">
            <PlanStepStatusIcon step={step} />
            <span
              className={`text-lg max-w-72 min-w-0 break-words leading-4 ${
                step.completed ? 'text-text-500' : 'text-text-300'
              }`}
            >
              {step.description}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

interface CodexPlanProgressPillProps {
  steps: readonly WorkbenchStep[];
  isComplete?: boolean;
  language: CodexPillLanguage;
  /** Ma donutAnimateOnMountDelayMs：契约 §6.4 = 150ms。 */
  donutAnimateOnMountDelayMs?: number;
}

export function CodexPlanProgressPill({
  steps,
  isComplete = false,
  language,
  donutAnimateOnMountDelayMs = 0,
}: CodexPlanProgressPillProps): ReactNode {
  // vO：空 plan → 4px 圆点兜底（size-1 rounded-full bg-chart-blue → NC bg-accent）
  if (steps.length === 0) {
    return <span className="size-1 rounded-full bg-accent" />;
  }

  const { percent, currentIndex } = planProgressFromSteps(steps, isComplete);
  const tooltip = <PlanProgressTipContent steps={steps} />;

  return (
    <CodexHoverTooltip
      content={tooltip}
      sideOffset={8}
      maxWidth="min(24rem, calc(100vw - 16px))"
      contentClassName="flex"
    >
      <span className="-my-1.5 inline-flex max-w-full min-w-0 cursor-pointer py-1.5 hover:text-text-100">
        <span className="flex max-w-full min-w-0 items-center gap-1.5 text-lg text-text-300">
          <CodexPlanDonut
            percent={percent}
            animateOnMount
            animateOnMountDelayMs={donutAnimateOnMountDelayMs}
            className="text-accent"
          />
          <span className="whitespace-nowrap tabular-nums">
            {tLang(language, 'codex.todoPlan.pillProgress', {
              stepNumber: String(currentIndex + 1),
              stepCount: String(steps.length),
            })}
          </span>
        </span>
      </span>
    </CodexHoverTooltip>
  );
}
