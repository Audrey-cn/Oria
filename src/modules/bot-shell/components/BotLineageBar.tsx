import { ArrowLeft, X } from 'lucide-react';
import type { BotLanguage } from '../model/types';
import './bot-turn-process.css';

export interface BotLineageParent {
  id: string;
  name: string;
}

export interface BotLineageBarProps {
  parentBot: BotLineageParent;
  currentBotName: string;
  currentRunning?: boolean;
  language: BotLanguage;
  onReturnToParent: (parentId: string) => void;
  onDismiss?: () => void;
}

/**
 * Quiet DS Bot-style subagent/teammate lineage breadcrumb shown when drilling
 * into a delegated Bot conversation from a parent Bot.
 */
export function BotLineageBar({
  parentBot,
  currentBotName,
  currentRunning = false,
  language,
  onReturnToParent,
  onDismiss,
}: BotLineageBarProps) {
  const backLabel = language === 'zh' ? `返回 ${parentBot.name}` : `Back to ${parentBot.name}`;
  const navLabel = language === 'zh' ? '协作来源导航' : 'Delegation lineage';

  return (
    <nav className="bot-lineage-bar" data-bot-lineage-bar aria-label={navLabel}>
      <button
        type="button"
        className="bot-lineage-back"
        onClick={() => onReturnToParent(parentBot.id)}
      >
        <ArrowLeft size={12} aria-hidden="true" />
        <span>{backLabel}</span>
      </button>
      <span className="bot-lineage-sep" aria-hidden="true">
        ›
      </span>
      <span
        className="bot-lineage-current"
        data-lineage-running={currentRunning ? 'true' : 'false'}
      >
        {currentRunning && <span className="bot-turn-process-dot" aria-hidden="true" />}
        <span>{currentBotName}</span>
      </span>
      {onDismiss && (
        <button
          type="button"
          className="bot-lineage-dismiss"
          aria-label={language === 'zh' ? '关闭来源条' : 'Dismiss lineage bar'}
          onClick={onDismiss}
        >
          <X size={12} aria-hidden="true" />
        </button>
      )}
    </nav>
  );
}
