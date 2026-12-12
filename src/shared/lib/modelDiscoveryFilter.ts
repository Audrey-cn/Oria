import { isUnavailableCatalogStandIn } from './oria-core/modelCatalogIdentity';

type ModelKind =
  | 'chat'
  | 'asr'
  | 'tts'
  | 'speech'
  | 'embedding'
  | 'rerank'
  | 'moderation'
  | 'image'
  | 'video'
  | 'unknown';

export interface DiscoveredModel {
  id: string;
  featured?: boolean;
  capabilities?: unknown;
}

const specialized: [ModelKind, RegExp, string][] = [
  ['asr', /^(asr|stt|whisper|transcribe|transcription)$/u, '语音/ASR'],
  ['tts', /^(tts|voiceclone|voicedesign)$/u, '语音/TTS'],
  ['speech', /^(voice|speech|audio)$/u, '语音'],
  ['embedding', /^(embedding|embeddings|embed|bge|clip)$/u, '嵌入'],
  ['rerank', /^(rerank|reranking|reranker)$/u, '重排'],
  ['moderation', /^(moderation|guard|ocr)$/u, '专用'],
  ['image', /^(image|imagen|diffusion|flux|t2i)$/u, '图像'],
  ['video', /^(sora|video|t2v)$/u, '视频'],
];
const chatFamily =
  /^(gpt|o1|o3|o4|claude|mimo|deepseek|qwen\d*|qwq|glm|kimi|minimax|gemini|grok|llama\d*|mistral|doubao|hunyuan|ernie|yi|step|gemma\d*|command|codex|sonnet|opus|haiku)$/u;
const primary = /(?:^|[-_.])(?:pro|flash|opus|reasoner)(?:$|[-_.])/iu;

function words(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/dall[-_.]e/gu, 'image')
    .split(/[-_.\s]+/u);
}

function declaredKind(capabilities: unknown): ModelKind | undefined {
  if (typeof capabilities === 'string' || Array.isArray(capabilities)) {
    const tokens = (Array.isArray(capabilities) ? capabilities : [capabilities]).flatMap((value) =>
      typeof value === 'string' ? words(value) : []
    );
    if (
      tokens.some((token) =>
        /^(chat|conversation|completion|reasoning|agent|llm|text)$/u.test(token)
      )
    ) {
      return 'chat';
    }
    return specialized.find(([, pattern]) => tokens.some((token) => pattern.test(token)))?.[0];
  }
  if (!capabilities || typeof capabilities !== 'object') return;
  const data = capabilities as Record<string, unknown>;
  if (data.chat === true || data.reasoning === true || data.supportsChat === true) return 'chat';
  return (
    declaredKind(data.type) ??
    declaredKind(data.output_modalities ?? data.outputModalities) ??
    declaredKind(data.modality ?? data.modalities ?? data.capabilities)
  );
}

export function classifyDiscoveredModel(modelId: string, capabilities?: unknown) {
  const shortId = modelId.split('/').at(-1) ?? modelId;
  const tokens = words(shortId);
  const kind =
    declaredKind(capabilities) ??
    specialized.find(([, pattern]) => tokens.some((token) => pattern.test(token)))?.[0] ??
    (tokens.some((token) => chatFamily.test(token)) ? 'chat' : 'unknown');
  const category = kind === 'chat' || kind === 'unknown' ? kind : 'non-chat';
  return {
    kind,
    category,
    sublabel: specialized.find(([type]) => type === kind)?.[2],
    recommended: kind === 'chat' && primary.test(shortId),
  };
}

const versionOrder = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
function tier(id: string): number {
  if (/(?:^|[-_.])(?:pro|opus|reasoner)(?:$|[-_.])/iu.test(id)) return 2;
  return Number(primary.test(id));
}
function version(id: string): string {
  return id.match(/\d+(?:\.\d+)*/u)?.[0] ?? '0';
}

export function recommendedDiscoveredModels(models: readonly DiscoveredModel[]): string[] {
  return [...new Map(models.map((model) => [model.id, model])).values()]
    .map((model) => ({
      ...model,
      classification: classifyDiscoveredModel(model.id, model.capabilities),
    }))
    .filter(({ classification }) => classification.category === 'chat')
    .sort(
      (left, right) =>
        Number(Boolean(right.featured)) - Number(Boolean(left.featured)) ||
        Number(right.classification.recommended) - Number(left.classification.recommended) ||
        versionOrder.compare(version(right.id), version(left.id)) ||
        tier(right.id) - tier(left.id) ||
        versionOrder.compare(left.id, right.id)
    )
    .slice(0, 3)
    .map(({ id }) => id);
}

export function providerFamily(provider: string): string | undefined {
  const slug = provider.toLowerCase().replace(/^custom:/u, '');
  if (/^(openai|openai-codex|codex)$/u.test(slug)) return 'openai';
  if (/^(anthropic|claude)$/u.test(slug)) return 'anthropic';
  if (/^deepseek$/u.test(slug)) return 'deepseek';
  if (/^(xiaomi|mimo)(?:$|[-_\s])/u.test(slug)) return 'xiaomi';
  if (/^minimax(?:$|[-_\s])/u.test(slug)) return 'minimax';
  if (/^(qwen|alibaba|dashscope)(?:$|[-_])/u.test(slug)) return 'qwen';
  if (/^(google|gemini)(?:$|[-_\s])/u.test(slug)) return 'google';
}

export function isForeignModelFamily(provider: string, model: string): boolean {
  const family = providerFamily(provider);
  if (!family) return false;
  const id = model.toLowerCase();
  const owner = /^(?:openai\/)?(?:gpt|o[134]|codex)(?:[-_.]|$)/u.test(id)
    ? 'openai'
    : /^(?:anthropic\/)?claude(?:[-_.]|$)/u.test(id)
      ? 'anthropic'
      : /^(?:xiaomi\/)?mimo(?:[-_.]|$)/u.test(id)
        ? 'xiaomi'
        : /^(?:deepseek-ai\/)?deepseek(?:[-_.]|$)/u.test(id)
          ? 'deepseek'
          : /^(?:google\/)?gemini(?:[-_.]|$)/u.test(id)
            ? 'google'
            : /^(?:qwen\/)?(?:qwen\d*|qwq)(?:[-_.]|$)/u.test(id)
              ? 'qwen'
              : /^(?:minimax\/)?minimax(?:[-_.]|$)/u.test(id)
                ? 'minimax'
                : undefined;
  return Boolean(owner && owner !== family);
}

export function visibleProviderModels<
  T extends { provider: string; model: string; warning?: string | null },
>(
  provider: {
    slug: string;
    models: readonly T[];
    customConfig?: { models: readonly string[]; discovery: boolean };
  },
  enabled?: readonly string[]
): T[] {
  const allowlist =
    enabled ??
    (provider.customConfig?.discovery === false ? provider.customConfig.models : undefined);
  return provider.models.filter((model) => {
    if (model.provider !== provider.slug || isUnavailableCatalogStandIn(model)) return false;
    if (allowlist) return allowlist.includes(model.model);
    const { category } = classifyDiscoveredModel(model.model);
    if (category === 'non-chat') return false;
    // Keep manually configured opaque deployment IDs on pre-curation providers.
    return (
      category === 'chat' ||
      !provider.customConfig?.discovery ||
      provider.customConfig.models.includes(model.model)
    );
  });
}
