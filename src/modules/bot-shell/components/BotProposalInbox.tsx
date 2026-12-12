import { RSI_SKILL_PROPOSAL_SESSION_ID } from '../../../../electron/shared/rsi';
import { formatBotUserError } from '../model/botErrorFormatting';
import { useEffect, useRef, useState } from 'react';
import { parseProposalJson, type Proposal } from '../../../shared/lib/proposal';
import { ProposalCard } from '../../../shared/ui/ProposalCard';
import type { BotLanguage } from '../model/types';

type LedgerItem = Awaited<ReturnType<NonNullable<ElectronAPI['proposalLedger']>['list']>>[number];
function itemProposal(item: LedgerItem, language: BotLanguage): Proposal | null {
  if (item.kind === 'skill' && item.sessionId === RSI_SKILL_PROPOSAL_SESSION_ID) {
    return {
      ...item,
      kind: 'skill',
      title: item.title ?? item.name ?? (language === 'zh' ? '技能提案' : 'Skill proposal'),
      // An approved skill still needs its separate apply operation after a failed install.
      ...(item.status === 'approved'
        ? {
            status: 'pending',
            summary: language === 'zh' ? '已批准，等待应用。' : 'Approved and ready to apply.',
          }
        : {}),
    };
  }
  if ((item.kind !== 'plan' && item.kind !== 'deliverable') || !item.authorBot?.trim()) return null;
  const parsed = parseProposalJson(item.content);
  return {
    ...(parsed ?? {}),
    ...item,
    title:
      item.title || parsed?.title || item.name || (item.kind === 'plan' ? 'Plan' : 'Deliverable'),
    content: parsed?.content ?? item.content,
    kind: item.kind,
    id: item.id,
  };
}
function proposalKey(proposal: Proposal): string {
  return JSON.stringify([
    proposal.title,
    proposal.authorBot ?? '',
    proposal.content ?? '',
    proposal.artifactPath ?? '',
  ]);
}
function inlineProposalIds(texts: string[]): Set<string> {
  const ids = new Set<string>();
  for (const text of texts)
    for (const match of text.matchAll(
      /(?:^|\n)\s*```(?:oria|newcc)-proposal\s*\n([\s\S]*?)\n\s*```/g
    )) {
      const proposal = parseProposalJson(match[1]);
      if (proposal) {
        if (proposal.id) ids.add(proposal.id);
        ids.add(proposalKey(proposal));
      }
    }
  return ids;
}

/** Chief reviews durable Bot proposals; merely viewing the inbox never decides them. */
export function BotProposalInbox({
  language,
  sessionId,
  disabled,
  inlineTexts,
  onSubmitDecision,
}: {
  language: BotLanguage;
  sessionId?: string;
  disabled?: boolean;
  inlineTexts: string[];
  onSubmitDecision: (text: string) => void | Promise<void>;
}) {
  const [items, setItems] = useState<LedgerItem[]>([]);
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const current = useRef(sessionId);
  current.current = sessionId;
  useEffect(() => {
    let stale = false;
    let request = 0;
    setItems([]);
    setError('');
    const api = window.electronAPI?.proposalLedger;
    if (!api?.list) return;
    function refresh() {
      const generation = ++request;
      void Promise.all([
        api!.list({ status: 'pending' }),
        // Include approved RSI skills so an incomplete apply can be retried after reload.
        typeof api!.apply === 'function'
          ? api!.list({
              status: 'approved',
              kind: 'skill',
              sessionId: RSI_SKILL_PROPOSAL_SESSION_ID,
            })
          : Promise.resolve([]),
      ])
        .then(([pending, approvedSkills]) => {
          if (stale || current.current !== sessionId || generation !== request) return;
          setError('');
          const next = new Map([...pending, ...approvedSkills].map((item) => [item.id, item]));
          setItems([...next.values()]);
        })
        .catch((cause) => {
          if (!stale && generation === request) setError(formatBotUserError(cause, language));
        });
    }
    refresh();
    const timer = window.setInterval(refresh, 5000);
    window.addEventListener('focus', refresh);
    return () => {
      stale = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [language, sessionId, revision]);
  const inline = inlineProposalIds(inlineTexts);
  const proposals = items.flatMap((item) => {
    const proposal = itemProposal(item, language);
    return proposal && !inline.has(item.id) && !inline.has(proposalKey(proposal))
      ? [{ item, proposal }]
      : [];
  });
  const requireCurrentConversation = () => {
    if (!alive.current || current.current !== sessionId) {
      throw new Error(
        language === 'zh' ? '会话已切换，请重新审阅。' : 'Conversation changed. Review again.'
      );
    }
  };
  if (!proposals.length && !error) return null;
  return (
    <section
      className="bot-proposal-inbox"
      data-bot-proposal-inbox
      aria-label={language === 'zh' ? '待审阅提案' : 'Proposals to review'}
    >
      <h3>{language === 'zh' ? '待审阅提案' : 'Proposals to review'}</h3>
      {error && (
        <p role="alert" className="bot-interactive-error">
          {error}
          <button type="button" onClick={() => setRevision((value) => value + 1)}>
            {language === 'zh' ? '重试' : 'Retry'}
          </button>
        </p>
      )}
      {proposals.map(({ item, proposal }) => {
        const card = { proposal, language, sessionId, disabled };
        const key = `${sessionId}:${item.id}`;
        if (proposal.kind === 'skill') {
          return (
            <ProposalCard
              key={key}
              {...card}
              onReviewDecision={async (decision, details) => {
                requireCurrentConversation();
                const ledger = window.electronAPI?.proposalLedger;
                if (!ledger?.apply)
                  throw new Error(
                    language === 'zh'
                      ? '技能提案服务不可用。'
                      : 'Skill proposal service is unavailable.'
                  );
                if (decision !== 'approved' || item.status !== 'approved') {
                  const reviewed = await ledger.decide(item.id, decision, details);
                  if (reviewed.status !== decision)
                    throw new Error(
                      language === 'zh'
                        ? '无法记录审阅结果。'
                        : 'Could not record the review decision.'
                    );
                  if (decision === 'rejected') return reviewed.status;
                }
                const applied = await ledger.apply(item.id);
                if (applied.status !== 'applied')
                  throw new Error(
                    language === 'zh' ? '无法应用技能。' : 'The skill could not be applied.'
                  );
                return applied.status;
              }}
            />
          );
        }
        return (
          <ProposalCard
            key={key}
            {...card}
            onSubmitDecision={async (text) => {
              requireCurrentConversation();
              await onSubmitDecision(text);
            }}
          />
        );
      })}
    </section>
  );
}
