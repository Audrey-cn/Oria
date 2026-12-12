import { useTurnDisclosure } from './TurnDisclosure';
import { ShieldCheck } from 'lucide-react';
import { TurnProcessFold } from '@/shared/ui/TurnProcessFold';
import type { ReactNode } from 'react';
import { formatThinkingElapsed } from './ThinkingBlock';

/**
 * Codex-style「Worked for Xs」wrapper: one collapsible for the whole interleaved
 * process (thinking + tools + mid-run text). Final answer body stays outside.
 */
export function OriaCoreTurnProcessBlock({
  elapsedMs,
  toolCount,
  language,
  children,
  defaultOpen = false,
  hasThinking = elapsedMs != null || toolCount === 0,
  sandboxProtected,
  attention,
  forceOpen = false,
  disclosureId = 'process',
  childDisclosureIds,
}: {
  elapsedMs?: number;
  toolCount: number;
  language: 'zh' | 'en';
  children: ReactNode;
  defaultOpen?: boolean;
  hasThinking?: boolean;
  disclosureId?: string;
  childDisclosureIds?: readonly string[];
  sandboxProtected?: boolean;
  attention?: string;
  forceOpen?: boolean;
}): ReactNode {
  const isZh = language === 'zh';
  const shieldLabel = isZh ? '本次步骤受沙盒护栏保护' : 'Sandboxed execution verified';
  const shieldTooltip = { title: shieldLabel };
  const elapsed =
    elapsedMs != null && Number.isFinite(elapsedMs) && elapsedMs >= 0
      ? formatThinkingElapsed(elapsedMs, false)
      : undefined;
  let summary: string;
  if (toolCount > 0) {
    summary = elapsed
      ? isZh
        ? `已执行 ${elapsed} · ${toolCount} 步操作`
        : `Worked for ${elapsed} · ${toolCount} ${toolCount === 1 ? 'step' : 'steps'}`
      : isZh
        ? `执行记录 · ${toolCount} 次操作`
        : `Execution log · ${toolCount} ${toolCount === 1 ? 'action' : 'actions'}`;
  } else if (elapsed) {
    summary = `${isZh ? '已思考' : 'Thought for'} ${elapsed}`;
  } else {
    summary = hasThinking ? (isZh ? '已思考' : 'Thought') : isZh ? '已完成' : 'Completed';
  }
  const [open, setOpen] = useTurnDisclosure(
    disclosureId,
    defaultOpen,
    childDisclosureIds ?? disclosureId === 'process'
  );

  return (
    <TurnProcessFold
      open={forceOpen || open}
      onToggle={() => {
        if (!forceOpen) setOpen(!open);
      }}
      toolCount={toolCount}
      summary={
        <>
          <span className="min-w-0 flex-1 truncate font-medium" data-process-title>
            {summary}
          </span>
          {attention && (
            <span className="shrink-0 text-warning" data-process-attention>
              {attention}
            </span>
          )}
          {sandboxProtected && (
            <ShieldCheck
              size={14}
              className="shrink-0 text-emerald-400/80"
              data-sandbox-protected-icon
              {...shieldTooltip}
              aria-label={shieldLabel}
              role="img"
            >
              <title>{shieldLabel}</title>
            </ShieldCheck>
          )}
        </>
      }
    >
      {children}
    </TurnProcessFold>
  );
}
