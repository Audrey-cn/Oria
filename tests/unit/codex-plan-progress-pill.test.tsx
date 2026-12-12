import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  CodexPlanDonut,
  CodexPlanProgressPill,
  PlanProgressTipContent,
  planProgressFromSteps,
} from '../../src/modules/chat-shell/components/CodexPlanProgressPill';
import type { PlanStep } from '../../src/entities/run';

function steps(...statuses: Array<'pending' | 'in_progress' | 'completed'>): PlanStep[] {
  return statuses.map((status, index) => ({
    id: `step-${index + 1}`,
    description: `工作 ${index + 1}`,
    completed: status === 'completed',
    ...(status === 'in_progress' ? { inProgress: true } : {}),
  }));
}

const allCompleted = steps('completed', 'completed', 'completed');

describe('planProgressFromSteps (vO percent/current-step formula, 契约 §6.4)', () => {
  it('percent 0 when nothing completed', () => {
    expect(planProgressFromSteps(steps('pending', 'in_progress', 'pending'), false).percent).toBe(
      0
    );
  });

  it('percent = completed/total*100 (50% with 1 of 2 done)', () => {
    expect(planProgressFromSteps(steps('completed', 'in_progress'), false).percent).toBe(50);
  });

  it('isComplete forces percent 100 even with partial steps', () => {
    expect(planProgressFromSteps(steps('completed', 'pending'), true).percent).toBe(100);
  });

  it('current step = first in_progress', () => {
    expect(
      planProgressFromSteps(steps('completed', 'in_progress', 'pending'), false).currentIndex
    ).toBe(1);
  });

  it('current step = first non-completed when no in_progress', () => {
    expect(
      planProgressFromSteps(steps('completed', 'completed', 'pending'), false).currentIndex
    ).toBe(2);
  });

  it('current step = last when all complete', () => {
    expect(planProgressFromSteps(allCompleted, false).currentIndex).toBe(2);
  });
});

describe('CodexPlanDonut (be/yps geometry, 契约 §6.4)', () => {
  it('renders the 12px viewBox ring with progress arc at the given percent', () => {
    const html = renderToStaticMarkup(<CodexPlanDonut percent={50} />);
    expect(html).toContain('viewBox="0 0 12 12"');
    expect(html).toContain('stroke-dasharray="100"');
    expect(html).toContain('stroke-dashoffset="50"');
    expect(html).toContain('rotate(-90 6 6)');
    expect(html).toContain('stroke-linecap="round"');
    // track: opacity 0.16
    expect(html).toContain('stroke-opacity="0.16"');
  });

  it('hides the progress arc at percent 0 (只留轨道)', () => {
    const html = renderToStaticMarkup(<CodexPlanDonut percent={0} />);
    expect(html).toContain('stroke-dashoffset="100"');
    expect(html).toContain('opacity-0');
  });

  it('applies the fill animation class only when animateOnMount', () => {
    const plain = renderToStaticMarkup(<CodexPlanDonut percent={80} />);
    expect(plain).not.toContain('plan-donut-fill');
    const mounted = renderToStaticMarkup(<CodexPlanDonut percent={80} animateOnMount />);
    expect(mounted).toContain('plan-donut-fill');
  });

  it('applies the Codex 150ms mount delay when requested (Ma Ia=0.15)', () => {
    const html = renderToStaticMarkup(
      <CodexPlanDonut percent={80} animateOnMount animateOnMountDelayMs={150} />
    );
    expect(html).toContain('animation-delay:150ms');
  });
});

describe('CodexPlanProgressPill (vO/_O pill)', () => {
  it('renders the empty-plan 4px dot fallback (size-1 bg-accent)', () => {
    const html = renderToStaticMarkup(<CodexPlanProgressPill steps={[]} language="zh" />);
    expect(html).toContain('size-1 rounded-full bg-accent');
    expect(html).not.toContain('第');
  });

  it('renders the R1 step counter (`codex.todoPlan.pillProgress`, zh 逐字)', () => {
    const html = renderToStaticMarkup(
      <CodexPlanProgressPill steps={steps('completed', 'in_progress', 'pending')} language="zh" />
    );
    expect(html).toContain('第 2 / 3 步');
  });

  it('renders the R1 step counter (en defaultMessage)', () => {
    const html = renderToStaticMarkup(
      <CodexPlanProgressPill steps={steps('completed', 'in_progress', 'pending')} language="en" />
    );
    expect(html).toContain('Step 2 / 3');
  });

  it('renders donut at 100 when isComplete', () => {
    const html = renderToStaticMarkup(
      <CodexPlanProgressPill steps={steps('pending')} isComplete language="zh" />
    );
    expect(html).toContain('stroke-dashoffset="0"');
  });

  it('renders the pill container classes verbatim (契约 §6.3)', () => {
    const html = renderToStaticMarkup(
      <CodexPlanProgressPill steps={steps('in_progress')} language="zh" />
    );
    expect(html).toContain(
      '-my-1.5 inline-flex max-w-full min-w-0 cursor-pointer py-1.5 hover:text-text-100'
    );
    expect(html).toContain('flex max-w-full min-w-0 items-center gap-1.5 text-lg text-text-300');
    expect(html).toContain('whitespace-nowrap tabular-nums');
    expect(html).toContain('第 1 / 1 步');
  });
});

describe('PlanProgressTipContent (SO/CO tooltip rows)', () => {
  const plan = steps('completed', 'in_progress', 'pending');

  it('renders one row per step with the status icon slot and title', () => {
    const html = renderToStaticMarkup(<PlanProgressTipContent steps={plan} />);
    expect(html).toContain('工作 1');
    expect(html).toContain('工作 2');
    expect(html).toContain('工作 3');
    expect(html).toContain('flex max-w-80 min-w-0 items-start gap-2');
    expect(html).toContain('flex size-4 shrink-0 items-center justify-center overflow-hidden');
  });

  it('marks completed rows text-tertiary (NC text-text-500) and keeps others secondary', () => {
    const html = renderToStaticMarkup(<PlanProgressTipContent steps={plan} />);
    expect(html).toContain('text-text-500'); // 完成态
    expect(html).toContain('text-text-300'); // 常态
  });

  it('renders completed steps with a check icon and pending with a circle', () => {
    const html = renderToStaticMarkup(<PlanProgressTipContent steps={plan} />);
    expect(html).toContain('lucide-circle-check'); // CheckCircle2
    expect(html).toContain('lucide-circle'); // 空圆（pending）
  });

  it('uses the scroll mask container verbatim (契约 §6.3)', () => {
    const html = renderToStaticMarkup(<PlanProgressTipContent steps={plan} />);
    expect(html).toContain('vertical-scroll-fade-mask');
    expect(html).toContain('--edge-fade-distance:1rem');
  });
});
