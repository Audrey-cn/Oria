import { ChevronDown } from 'lucide-react';
import type { BotLanguage } from '../model/types';

export function BotDrawerDisclosure({
  expanded,
  controls,
  onToggle,
  moreLabel,
  language,
}: {
  expanded: boolean;
  controls: string;
  onToggle: () => void;
  moreLabel: string;
  language: BotLanguage;
}) {
  return (
    <button
      type="button"
      className="bot-drawer-disclosure"
      aria-expanded={expanded}
      aria-controls={controls}
      onClick={onToggle}
    >
      <ChevronDown size={13} aria-hidden="true" />
      {expanded ? (language === 'zh' ? '收起' : 'Show less') : moreLabel}
    </button>
  );
}
