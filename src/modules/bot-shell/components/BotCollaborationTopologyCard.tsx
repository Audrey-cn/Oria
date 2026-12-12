import { useState } from 'react';
import { ArrowUpRight, Check, Copy, GitBranch, RotateCcw } from 'lucide-react';
import type { BotShellController } from '../hooks/useBotShell';
import type {
  BotDelegationItem,
  BotDelegationStatus,
  BotTaskRecovery,
} from '../model/botInteractiveCards';
import { serializeTopologyBlueprintYaml } from '../model/teamBlueprints';
import type { BotCardView, BotLanguage } from '../model/types';
import { BotOrb } from './BotOrb';
import { formatBotUserError } from '../model/botErrorFormatting';

interface TopologyBranchNode {
  key: string;
  title: string;
  target?: string;
  status: BotDelegationStatus;
  result?: string;
}

const STATUS_META: Record<
  BotDelegationStatus,
  { zh: string; en: string; dotClass: string; badgeClass: string }
> = {
  dispatched: {
    zh: '已派发',
    en: 'Dispatched',
    dotClass: 'bg-sky-400',
    badgeClass: 'text-sky-300 border-sky-400/30 bg-sky-500/10',
  },
  running: {
    zh: '运行中',
    en: 'Running',
    dotClass: 'bg-amber-400 animate-pulse',
    badgeClass: 'text-amber-300 border-amber-400/30 bg-amber-500/10',
  },
  recovered: {
    zh: '已完成',
    en: 'Done',
    dotClass: 'bg-emerald-400',
    badgeClass: 'text-emerald-300 border-emerald-400/30 bg-emerald-500/10',
  },
  failed: {
    zh: '失败',
    en: 'Failed',
    dotClass: 'bg-rose-400',
    badgeClass: 'text-rose-300 border-rose-400/30 bg-rose-500/10',
  },
};

function matchTargetCard(cards: readonly BotCardView[] | undefined, target?: string) {
  if (!target || !cards?.length) return undefined;
  const normalized = target.trim().toLowerCase();
  if (!normalized) return undefined;
  return cards.find(
    (card) =>
      card.id.toLowerCase() === normalized ||
      card.profile?.toLowerCase() === normalized ||
      card.displayName.trim().toLowerCase() === normalized
  );
}

function collectTopologyBranches(delegations: readonly BotTaskRecovery[]): TopologyBranchNode[] {
  const nodes: TopologyBranchNode[] = [];
  for (const task of delegations) {
    if (task.items?.length) {
      task.items.forEach((item: BotDelegationItem, index) => {
        nodes.push({
          key: `${task.sessionId}:${task.id}:${item.id || index}`,
          title: item.title || task.summary,
          target: item.target ?? task.target,
          status: item.status,
          result: item.result,
        });
      });
    } else {
      nodes.push({
        key: `${task.sessionId}:${task.id}`,
        title: task.summary,
        target: task.target,
        status: task.status,
        result: task.result,
      });
    }
  }
  return nodes;
}

export function BotCollaborationTopologyCard({
  language,
  controller: c,
  bot,
}: {
  language: BotLanguage;
  controller: BotShellController;
  bot: BotCardView;
}) {
  const zh = language === 'zh';
  const [copiedBlueprint, setCopiedBlueprint] = useState(false);
  const sessionId = c.activeSessionId;
  const delegations = [
    ...new Map(
      [...(c.taskRecoveries ?? []), ...(c.interactiveState?.tasks.map((task) => task.value) ?? [])]
        .filter((task) => !sessionId || task.sessionId === sessionId)
        .map((task) => [`${task.sessionId}:${task.id}`, task] as const)
    ).values(),
  ];

  const branches = collectTopologyBranches(delegations);
  if (branches.length === 0) return null;

  const doneCount = branches.filter((node) => node.status === 'recovered').length;
  const activeCount = branches.filter(
    (node) => node.status === 'dispatched' || node.status === 'running'
  ).length;
  const rootSlug = bot.sessionId ? bot.id : bot.profile;

  return (
    <section
      className="bot-info-section"
      data-bot-collaboration-topology
      aria-label={zh ? '多 Bot 协作拓扑' : 'Multi-Bot collaboration topology'}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="bot-info-section-title m-0 flex items-center gap-1.5">
          <GitBranch size={13} aria-hidden="true" />
          <span>{zh ? '协作拓扑' : 'Collaboration topology'}</span>
        </h3>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-topology-export-blueprint
            onClick={() => {
              const yaml = serializeTopologyBlueprintYaml(
                bot.displayName,
                branches.map((node) => ({
                  target:
                    matchTargetCard(c.allCards, node.target)?.displayName ??
                    node.target ??
                    (zh ? '专职子 Bot' : 'Specialist Bot'),
                  title: node.title,
                  status: node.status,
                })),
                language
              );
              void navigator.clipboard?.writeText?.(yaml).catch(() => undefined);
              setCopiedBlueprint(true);
              window.setTimeout(() => setCopiedBlueprint(false), 2000);
            }}
            className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-border-subtle bg-control/40 px-2 py-0.5 text-[11px] text-text-300 transition-colors hover:bg-control-hover hover:text-text-100"
          >
            {copiedBlueprint ? (
              <Check size={11} aria-hidden="true" />
            ) : (
              <Copy size={11} aria-hidden="true" />
            )}
            <span>
              {copiedBlueprint
                ? zh
                  ? '已复制蓝图'
                  : 'Copied YAML'
                : zh
                  ? '导出蓝图'
                  : 'Export YAML'}
            </span>
          </button>
          <span className="rounded-full border border-border-subtle bg-control/40 px-2 py-0.5 text-[11px] text-text-300">
            {activeCount > 0
              ? zh
                ? `运行中 ${activeCount} · 完成 ${doneCount}/${branches.length}`
                : `${activeCount} active · ${doneCount}/${branches.length} done`
              : zh
                ? `已完成 ${doneCount}/${branches.length}`
                : `${doneCount}/${branches.length} done`}
          </span>
        </div>
      </div>

      <div className="rounded-[var(--oria-radius-md)] border border-border-subtle bg-[var(--oria-surface-card)] p-3">
        <div className="flex items-center gap-2">
          <BotOrb slug={rootSlug} size="message" language={language} running={activeCount > 0} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-xs font-medium text-text-100">{bot.displayName}</div>
            <div className="text-[11px] text-text-400">
              {zh
                ? `统筹协调 ${branches.length} 个协作分支`
                : `Coordinating ${branches.length} branch${branches.length === 1 ? '' : 'es'}`}
            </div>
          </div>
        </div>

        <ol className="mt-2.5 ml-3 flex flex-col gap-2 border-l border-border-subtle pl-3">
          {branches.map((node) => {
            const targetCard = matchTargetCard(c.allCards, node.target);
            const targetSlug = targetCard
              ? targetCard.sessionId
                ? targetCard.id
                : targetCard.profile
              : (node.target ?? null);
            const targetLabel =
              targetCard?.displayName ?? node.target ?? (zh ? '专职子 Bot' : 'Specialist Bot');
            const meta = STATUS_META[node.status];
            return (
              <li
                key={node.key}
                data-topology-branch={node.status}
                className="relative rounded-[var(--oria-radius-sm)] border border-border-subtle/80 bg-control/25 px-2.5 py-2"
              >
                <span
                  aria-hidden="true"
                  className="absolute -left-3 top-4 h-px w-3 bg-border-subtle"
                />
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <BotOrb
                      slug={targetSlug}
                      size="message"
                      language={language}
                      running={node.status === 'running' || node.status === 'dispatched'}
                    />
                    <span className="truncate text-xs font-medium text-text-100">
                      {targetLabel}
                    </span>
                  </div>
                  <span
                    className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium ${meta.badgeClass}`}
                  >
                    <span aria-hidden="true" className={`size-1.5 rounded-full ${meta.dotClass}`} />
                    {zh ? meta.zh : meta.en}
                  </span>
                </div>

                <p className="mt-1 line-clamp-2 text-xs text-text-300">{node.title}</p>
                {node.result ? (
                  <p className="mt-1 line-clamp-2 text-[11px] text-text-400">
                    {node.status === 'failed'
                      ? formatBotUserError(node.result, language)
                      : node.result}
                  </p>
                ) : null}

                {(targetCard || node.status === 'failed') && (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    {targetCard && (
                      <button
                        type="button"
                        onClick={() => c.selectBot(targetCard)}
                        className="inline-flex cursor-pointer items-center gap-0.5 rounded-[var(--oria-radius-sm)] border border-border-subtle px-2 py-0.5 text-[11px] text-text-300 transition-colors hover:bg-control-hover hover:text-text-100"
                      >
                        <span>{zh ? '打开子 Bot' : 'Open Bot'}</span>
                        <ArrowUpRight size={11} aria-hidden="true" />
                      </button>
                    )}
                    {node.status === 'failed' && (
                      <button
                        type="button"
                        onClick={() => {
                          const retryPrompt = zh
                            ? `请仅重跑失败的协作分支「${node.title}」（目标：${targetLabel}），保留其他已完成分支的结果并汇总。`
                            : `Retry only the failed collaboration branch “${node.title}” (target: ${targetLabel}), keeping results from completed branches.`;
                          void c.sendPrompt(retryPrompt);
                        }}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-[var(--oria-radius-sm)] border border-rose-400/30 bg-rose-500/10 px-2 py-0.5 text-[11px] text-rose-300 transition-colors hover:bg-rose-500/20"
                      >
                        <RotateCcw size={11} aria-hidden="true" />
                        <span>{zh ? '重跑分支' : 'Retry branch'}</span>
                      </button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}
