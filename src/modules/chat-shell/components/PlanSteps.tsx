import { memo } from 'react';
import type { AppSettings } from '../../../types';
import type { PlanStep } from '../../../entities/run';
import { TaskChecklistCard } from './WorkbenchStepsCard';

interface PlanStepsProps {
  steps: PlanStep[];
  language: AppSettings['language'];
  expanded?: boolean;
  isExecuting?: boolean;
  onApply?: () => void;
  onExpandedChange?: (expanded: boolean) => void;
}

export const PlanSteps = memo(function PlanSteps({ steps, isExecuting, ...props }: PlanStepsProps) {
  // A persisted in-progress flag only animates while the executor is live.
  const displaySteps = isExecuting ? steps : steps.map((step) => ({ ...step, inProgress: false }));
  return (
    <TaskChecklistCard
      {...props}
      steps={displaySteps}
      isLive={isExecuting}
      onApply={steps.some((step) => step.failed) ? undefined : props.onApply}
    />
  );
});
