import { ChevronDown } from 'lucide-react';
import { OriaThinkingMascot } from '../../../shared/ui/OriaThinkingMascot';
import type { MissionControlState } from '../hooks/useMissionControlState';
import './mission-control.css';

export function MissionControlPill({
  state,
  language,
  open,
  onToggle,
}: {
  state: MissionControlState;
  language: 'zh' | 'en';
  open: boolean;
  onToggle: () => void;
}) {
  if (!state.isVisible) return null;
  const parts = [];
  if (state.activeAgents)
    parts.push(
      language === 'zh'
        ? `${state.activeAgents} 个子智能体并行`
        : `${state.activeAgents} agents running`
    );
  else if (state.inProgress.length)
    parts.push(
      language === 'zh'
        ? `${state.inProgress.length} 项进行中`
        : `${state.inProgress.length} in progress`
    );
  if (state.needsReview.length)
    parts.push(
      language === 'zh'
        ? `${state.needsReview.length} 项待审批`
        : `${state.needsReview.length} awaiting review`
    );
  return (
    <button
      className="mission-pill"
      type="button"
      aria-expanded={open}
      aria-controls="mission-drawer"
      onClick={onToggle}
    >
      {state.inProgress.length > 0 && <OriaThinkingMascot size={16} />}
      {state.needsReview.length > 0 && <span className="mission-dot" aria-hidden />}
      <span>{parts.join(' · ') || (language === 'zh' ? '任务进行中' : 'Active tasks')}</span>
      <ChevronDown size={14} aria-hidden />
    </button>
  );
}
