import {
  buildPromptCacheProof,
  readPromptCacheProofUsage,
} from '../../../../electron/shared/cache-telemetry';

interface PromptCacheProofBadgeProps {
  /** Raw turn/session usage, or a message carrying usage in its metadata. */
  usage?: unknown;
  language: 'zh' | 'en';
}

export function PromptCacheProofBadge({ usage, language }: PromptCacheProofBadgeProps) {
  const snapshot = buildPromptCacheProof(readPromptCacheProofUsage(usage) ?? {});

  if (!snapshot.shouldDisplay) return null;

  const title =
    snapshot.cachedTokens === 0
      ? undefined
      : language === 'zh'
        ? `缓存 token：${snapshot.cachedTokens} / 提示词 token 总数：${snapshot.totalPromptTokens}`
        : `Cached tokens: ${snapshot.cachedTokens} / Total prompt tokens: ${snapshot.totalPromptTokens}`;

  return (
    <span
      data-prompt-cache-proof
      title={title}
      className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-[var(--oria-border-hairline)] px-1.5 py-0.5 text-[10px] leading-4 tabular-nums text-[var(--oria-text-muted)]"
    >
      {snapshot.formatBadge(language)}
    </span>
  );
}
