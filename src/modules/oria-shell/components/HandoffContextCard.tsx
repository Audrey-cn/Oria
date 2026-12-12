import type { ConversationProfileHandoffContext } from '../../../entities/session';
import type { AppSettings } from '../../../types';

interface HandoffContextCardProps {
  context: ConversationProfileHandoffContext;
  sourceProfile: string | null;
  language: AppSettings['language'];
}

function agentName(profile: string | null): string {
  if (!profile) return 'Default Agent';
  return `${profile.charAt(0).toUpperCase()}${profile.slice(1)} Agent`;
}

function ContextSection({ title, items }: { title: string; items: readonly string[] }) {
  if (!items.length) return null;
  return (
    <section>
      <h3 className="text-[11px] font-semibold uppercase tracking-wide text-text-500">{title}</h3>
      <ul className="mt-1 space-y-0.5 text-xs leading-5 text-text-300">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </section>
  );
}

export function HandoffContextCard({ context, sourceProfile, language }: HandoffContextCardProps) {
  const zh = language === 'zh';
  return (
    <aside
      data-oria-core-handoff-context
      role="region"
      tabIndex={0}
      aria-label={zh ? '转交上下文' : 'Handoff context'}
      className="mx-auto mt-3 w-[calc(100%-2rem)] max-w-[760px] shrink-0 rounded-xl border border-accent/20 bg-accent/[0.035] px-4 py-3 outline-none focus-visible:ring-2 focus-visible:ring-accent"
    >
      <p className="text-sm font-medium text-text-200">
        {zh
          ? `上下文由 ${agentName(sourceProfile)} 转交`
          : `Context handed off from ${agentName(sourceProfile)}`}
      </p>
      <p className="mt-1 text-sm leading-5 text-text-300">{context.objective}</p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <ContextSection title={zh ? '事实' : 'Facts'} items={context.facts} />
        <ContextSection title={zh ? '决策' : 'Decisions'} items={context.decisions} />
        <ContextSection title={zh ? '已完成' : 'Completed'} items={context.completed} />
        <ContextSection title={zh ? '待办' : 'Remaining'} items={context.remaining} />
        <ContextSection title={zh ? '风险' : 'Risks'} items={context.risks} />
        {context.attachments.length ? (
          <ContextSection
            title={zh ? '附件' : 'Attachments'}
            items={context.attachments.map((attachment) => attachment.filename)}
          />
        ) : null}
      </div>
    </aside>
  );
}
