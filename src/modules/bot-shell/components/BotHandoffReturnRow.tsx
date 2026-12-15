import { useContext } from 'react';
import { ArrowUpRight, CheckCircle2, CircleAlert } from 'lucide-react';
import type { BotHandoffReturnRef } from '../../../shared/lib/botHandoff';
import type { BotLanguage } from '../model/types';
import { BotHandoffNavigationContext } from './BotHandoffNavigationContext';

/** Quiet single-line receipt for a result returned from a handed-over task. */
export function BotHandoffReturnRow({
  handoff,
  label,
  language,
}: {
  handoff: BotHandoffReturnRef;
  label: string;
  language: BotLanguage;
}) {
  const open = useContext(BotHandoffNavigationContext);
  const zh = language === 'zh';
  const failed = handoff.status === 'failed';
  const Icon = failed ? CircleAlert : CheckCircle2;
  const action = failed
    ? zh
      ? '未完成 · 查看原因'
      : 'Not finished · See why'
    : zh
      ? '查看结果'
      : 'View result';
  return (
    <div className="bot-handoff-return" data-bot-handoff-return={handoff.status} role="status">
      <Icon size={14} strokeWidth={1.75} aria-hidden="true" />
      <span className="bot-handoff-return-text">{label}</span>
      {open && (
        <button type="button" className="bot-handoff-return-action" onClick={() => open(handoff)}>
          {action}
          <ArrowUpRight size={12} strokeWidth={1.75} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
