type PublicReasoningCatalog = Awaited<ReturnType<ElectronAPI['oriaCore']['listModelOptions']>>;
type PublicReasoningModel = PublicReasoningCatalog['providers'][number]['models'][number];
/** Exact wire values are owned by the public Oria Core Gateway contract. */
export type OriaCoreReasoningEffort = NonNullable<PublicReasoningModel['reasoningEfforts']>[number];
export type OriaCoreReasoningIntent = 'off' | 'light' | 'balanced' | 'deep';
export type OriaCoreReasoningIdentity = Pick<PublicReasoningModel, 'provider' | 'model'>;
export type OriaCoreReasoningModel = OriaCoreReasoningIdentity & {
  reasoningEfforts?: readonly OriaCoreReasoningEffort[];
};
export interface OriaCoreReasoningCapability {
  kind: 'unsupported' | 'fixed' | 'binary' | 'tiered';
  source: 'gateway' | 'registry' | 'rejected' | 'unsupported';
  efforts: readonly OriaCoreReasoningEffort[];
}

const rejectedIdentities = new Set<string>();
const rejectionListeners = new Set<() => void>();
let rejectionRevision = 0;
const identityKey = (identity: OriaCoreReasoningIdentity) =>
  JSON.stringify([identity.provider, identity.model]);

export function hasRejectedReasoningEffort(identity: OriaCoreReasoningIdentity): boolean {
  return rejectedIdentities.has(identityKey(identity));
}

function publishRejections() {
  rejectionRevision += 1;
  for (const listener of rejectionListeners) listener();
}

export function markReasoningEffortRejected(identity: OriaCoreReasoningIdentity): void {
  const key = identityKey(identity);
  if (rejectedIdentities.has(key)) return;
  rejectedIdentities.add(key);
  publishRejections();
}

export function clearRejectedReasoningEfforts(identity?: OriaCoreReasoningIdentity): void {
  if (identity) {
    if (rejectedIdentities.delete(identityKey(identity))) publishRejections();
  } else if (rejectedIdentities.size) {
    rejectedIdentities.clear();
    publishRejections();
  }
}

export function subscribeReasoningEffortRejections(listener: () => void): () => void {
  rejectionListeners.add(listener);
  return () => rejectionListeners.delete(listener);
}

export function getReasoningEffortRejectionRevision(): number {
  return rejectionRevision;
}

/** Only parameter rejection disables the capability; auth/network/quota failures do not. */
export function isReasoningEffortRejection(cause: unknown): boolean {
  const parts: string[] = [];
  const visited = new Set<object>();
  const visit = (value: unknown, depth: number) => {
    if (typeof value === 'string') parts.push(value);
    else if (value && typeof value === 'object' && depth < 5 && !visited.has(value)) {
      visited.add(value);
      for (const key of ['message', 'error', 'detail', 'reason', 'code', 'data', 'param']) {
        visit((value as Record<string, unknown>)[key], depth + 1);
      }
    }
  };
  visit(cause, 0);
  const message = parts.join(' ');
  if (
    /unsupported[_ -]value|invalid[_ -]value|supported\s+values|must\s+be\s+one\s+of|does\s+not\s+support\s+['"]/iu.test(
      message
    )
  )
    return false;
  return (
    /reasoning[_ -]effort/iu.test(message) &&
    /unsupported|not\s+supported|not\s+allowed|not\s+permitted|unrecognized|unrecognised|unknown\s+(?:parameter|argument|field)|unexpected\s+(?:keyword|parameter|argument)|invalid\s+(?:parameter|argument|field)/iu.test(
      message
    )
  );
}

export function resolveReasoningCapability(
  model: OriaCoreReasoningModel | null | undefined
): OriaCoreReasoningCapability {
  if (!model) return { kind: 'unsupported', source: 'unsupported', efforts: [] };
  if (hasRejectedReasoningEffort(model))
    return { kind: 'unsupported', source: 'rejected', efforts: [] };
  if (model.reasoningEfforts?.length) {
    const efforts = [...new Set(model.reasoningEfforts)];
    return {
      kind: efforts.length === 2 && efforts.includes('none') ? 'binary' : 'tiered',
      source: 'gateway',
      efforts,
    };
  }
  const family = model.model.toLowerCase().split('/').at(-1) ?? '';
  if (/^(?:deepseek-r1|qwq)(?:$|[-.])/u.test(family))
    return { kind: 'fixed', source: 'registry', efforts: [] };
  if (
    /^(?:qwen3|deepseek-v(?:3\.2|4)|glm-(?:4\.5|5)|kimi-k(?:2|3)-thinking|mimo-(?:v2\.6|.+thinking))(?:$|[-.])/u.test(
      family
    )
  ) {
    return { kind: 'binary', source: 'registry', efforts: ['none', 'medium'] };
  }
  if (/^o[134](?:$|[-.])/u.test(family)) {
    return { kind: 'tiered', source: 'registry', efforts: ['low', 'medium', 'high'] };
  }
  if (
    /^(?:gpt-(?:5|6)|claude-(?:3-7|4|5)|claude-(?:opus|sonnet)-(?:4|5)|gemini-(?:2\.5|3|4))(?:$|[-.])/u.test(
      family
    )
  ) {
    return { kind: 'tiered', source: 'registry', efforts: ['none', 'low', 'medium', 'high'] };
  }
  return { kind: 'unsupported', source: 'unsupported', efforts: [] };
}

export function reasoningIntentFromEffort(
  effort: OriaCoreReasoningEffort | null | undefined
): OriaCoreReasoningIntent {
  if (effort === 'none') return 'off';
  if (effort === 'minimal' || effort === 'low') return 'light';
  if (!effort || effort === 'medium') return 'balanced';
  return 'deep';
}

const effortRank: Record<OriaCoreReasoningEffort, number> = {
  none: 0,
  minimal: 1,
  low: 1,
  medium: 2,
  high: 3,
  xhigh: 4,
  max: 4,
  ultra: 4,
};
const intentRank: Record<OriaCoreReasoningIntent, number> = {
  off: 0,
  light: 1,
  balanced: 2,
  deep: 3,
};

export function mapReasoningIntent(
  intent: OriaCoreReasoningIntent,
  capability: OriaCoreReasoningCapability
): OriaCoreReasoningEffort | null {
  if (capability.kind === 'fixed' || capability.kind === 'unsupported') return null;
  if (capability.kind === 'binary')
    return (
      (intent === 'off' ? 'none' : capability.efforts.find((effort) => effort !== 'none')) ?? null
    );
  const target = intentRank[intent];
  return (
    [...capability.efforts].sort((left, right) => {
      const distance = Math.abs(effortRank[left] - target) - Math.abs(effortRank[right] - target);
      // At equal distance favor enough reasoning for the requested intent.
      return distance || effortRank[right] - effortRank[left];
    })[0] ?? null
  );
}

/** Present every advertised wire value with a distinct, localized label. */
export function reasoningOptions(
  capability: OriaCoreReasoningCapability,
  language: 'en' | 'zh'
): Array<{ effort: OriaCoreReasoningEffort; label: string }> {
  if (capability.kind === 'fixed' || capability.kind === 'unsupported') return [];
  const labels = {
    none: { zh: '关闭', en: 'Off' },
    minimal: { zh: '最低', en: 'Minimal' },
    low: { zh: '低', en: 'Low' },
    medium: { zh: '中', en: 'Medium' },
    high: { zh: '高', en: 'High' },
    xhigh: { zh: '极高', en: 'Extra high' },
    max: { zh: '最高', en: 'Max' },
    ultra: { zh: '超高', en: 'Ultra' },
  };
  const order = Object.keys(labels) as OriaCoreReasoningEffort[];
  return order
    .filter((effort) => capability.efforts.includes(effort))
    .map((effort) => ({
      effort,
      label:
        capability.kind === 'binary'
          ? effort === 'none'
            ? language === 'zh'
              ? '关'
              : 'Off'
            : language === 'zh'
              ? '开'
              : 'On'
          : labels[effort][language],
    }));
}
