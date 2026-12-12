import type {
  CliRoutingEngine,
  CliRoutingSelection,
  CliRoutingSlot,
  CliRoutingTarget,
} from '../../src/types/electron-api-features';

export const localCliEngines = ['codex-cli', 'claude-code', 'antigravity-cli', 'grok-cli'] as const;

export function isValidCliProfile(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(value);
}

export const auxiliaryTasksByRoutingSlot: Partial<Record<CliRoutingSlot, readonly string[]>> = {
  frontend: ['vision'],
  fast_utility: ['title_generation', 'compression', 'curator'],
  architecture: ['approval', 'triage_specifier'],
};

export const routingSlots = ['architecture', 'frontend', 'coding', 'docs', 'fast_utility'] as const;
export const defaultRoutingSelection = { engine: 'oria-core', model: 'default' } as const;

export function parseApiRoutingTarget(
  target?: string
): { provider: string; model: string } | undefined {
  const match = /^api:([^/\s\p{Cc}]+)\/([^\s\p{Cc}]+)$/u.exec(target ?? '');
  return match && match[0] === target ? { provider: match[1], model: match[2] } : undefined;
}

export function selectionFromRoutingTarget(target: CliRoutingTarget): CliRoutingSelection {
  if (target.startsWith('api:'))
    return { engine: 'oria-core', model: target as `api:${string}/${string}` };
  if (target.startsWith('cli:')) {
    const engine = localCliEngines.find(
      (id) => target === `cli:${id}` || target.startsWith(`cli:${id}:`)
    );
    if (engine) {
      const api = parseApiRoutingTarget(target.slice(engine.length + 5));
      return { engine, model: api ? `api:${api.provider}/${api.model}` : 'default' };
    }
  }
  return { ...defaultRoutingSelection };
}

/** Stable identifiers for persisted routing reviews and telemetry. */
export function selectionToRoutingTarget({ engine, model }: CliRoutingSelection): CliRoutingTarget {
  if (engine === 'oria-core') return model === 'default' ? 'oria-default' : model;
  return model === 'default' ? `cli:${engine}` : `cli:${engine}:${model}`;
}

export function isModelCompatibleWithCliEngine(
  engine: CliRoutingEngine,
  providerSlug: string
): boolean {
  const provider = providerSlug.trim().toLowerCase();
  if (engine === 'oria-core' || provider === 'default') return true;
  if (engine === 'antigravity-cli')
    return /^(google(?:-gemini|-ai-studio)?|gemini)$/u.test(provider);
  if (engine === 'grok-cli') return /^(xai|x-ai|grok)$/u.test(provider);
  if (/^custom(?::|-|$)/u.test(provider)) return true;
  if (engine === 'claude-code') {
    return /^(anthropic(?:-compatible)?|claude|deep-?seek|mimo|xiaomi(?:-mimo)?|minimax(?:-cn)?|moonshot|kimi(?:-coding(?:-cn)?)?|zhipu|zai|z-ai|openrouter|alibaba(?:-coding-plan)?|tencent-tokenplan)$/u.test(
      provider
    );
  }
  return /^(openai(?:-compatible|-codex)?|codex|openrouter|deep-?seek|mimo|xiaomi(?:-mimo)?|qwen(?:-code)?|alibaba(?:-coding-plan)?|dashscope|moonshot|kimi(?:-coding(?:-cn)?)?|zhipu|zai|z-ai|minimax(?:-cn)?|xai|grok|groq|fireworks|together|mistral|nvidia|ollama(?:-openai)?|lmstudio|vllm|siliconflow|huggingface|opencode(?:-zen|-go)?)$/u.test(
    provider
  );
}
