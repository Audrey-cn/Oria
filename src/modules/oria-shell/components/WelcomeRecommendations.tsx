import { CornerLeftDown, Files, GitCompareArrows, MessagesSquare } from 'lucide-react';
import type { WelcomeRecommendation } from '../model/welcomeRecommendations';

const icons = { followUp: MessagesSquare, change: GitCompareArrows, review: Files };
export function WelcomeRecommendations({
  items,
  projectName,
  language,
  hasDraft,
  insert,
}: {
  items: readonly WelcomeRecommendation[];
  projectName: string;
  language: 'zh' | 'en';
  hasDraft: boolean;
  insert: (text: string) => void;
}) {
  if (!items.length) return null;
  const zh = language === 'zh';
  const action = hasDraft
    ? zh
      ? '追加到下方输入框'
      : 'Append to message'
    : zh
      ? '填入下方输入框'
      : 'Insert into message';
  const categories = zh
    ? { followUp: '接着上次', change: '近期变更', review: '交叉核对' }
    : { followUp: 'Follow up', change: 'Recent change', review: 'Cross-check' };
  return (
    <section className="wb-context" aria-labelledby="wb-context-title">
      <div className="wb-context-heading">
        <h2 id="wb-context-title">{zh ? '根据上下文推荐' : 'Suggested for you'}</h2>
        {projectName && <span>{projectName}</span>}
      </div>
      <div className="wb-context-list">
        {items.map((card) => {
          const Icon = icons[card.kind];
          return (
            <button
              type="button"
              className="wb-context-card"
              key={card.kind + card.title}
              data-kind={card.kind}
              title={action}
              onClick={() => insert(card.prompt)}
            >
              <span className="wb-context-meta" data-kind={card.kind}>
                <span className="wb-context-badge" aria-hidden="true">
                  <Icon size={14} strokeWidth={1.75} />
                </span>
                {categories[card.kind]}
                <CornerLeftDown size={14} strokeWidth={1.75} aria-hidden />
              </span>
              <strong>{card.title}</strong>
              <span className="wb-context-hint">{card.hint}</span>
              <span className="sr-only">{action}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
