/**
 * Tool-mode auto-detection (L2-d'). Decides whether the New-CC transport should use
 * NATIVE function-calling or the PROMPT text-tool shim for a given model — so the
 * shim engages automatically for models that need it instead of relying on the
 * `ORIA_MODEL_TOOL_MODE` env flag.
 *
 * Precedence: explicit override (env/config) → declared capability → provider/model
 * heuristic. The default is deliberately conservative for LOCAL providers: small
 * local models frequently ignore native function-calling (verified: qwen2.5-coder:1.5b
 * emitted the call as text), so they get the prompt shim — which is a safe superset
 * (it also works for models that would have supported native, just less efficiently).
 * Hosted providers are native (OpenAI/Anthropic/OpenRouter/DeepSeek/… all support it).
 */

export type ToolMode = 'native' | 'prompt';

export interface ResolveToolModeInput {
  providerId: string;
  modelId: string;
  /** Explicit override (env `ORIA_MODEL_TOOL_MODE` or config) — always wins. */
  override?: ToolMode;
  /** Declared capability from model settings, if known — beats the heuristic. */
  capabilityNativeTools?: boolean;
}

/** Hosted providers whose models reliably support native function-calling. */
const HOSTED_NATIVE_PROVIDERS = new Set([
  'openai',
  'openai-compatible',
  'anthropic',
  'anthropic-compatible',
  'claude',
  'openrouter',
  'deepseek',
  'litellm',
  'one-api',
  'groq',
  'mistral',
  'together',
  'fireworks',
  'azure',
  'azure-openai',
]);

/** Local/self-hosted providers — native tool support is model-dependent. */
const LOCAL_PROVIDERS = new Set([
  'ollama',
  'ollama-openai',
  'lm-studio',
  'lmstudio',
  'vllm',
  'llamacpp',
  'llama-cpp',
  'localai',
  'jan',
  'koboldcpp',
]);

/**
 * Local model families with dependable OpenAI-style native tool calling (at a
 * non-tiny size). Conservative on purpose — anything not matched falls back to the
 * prompt shim.
 */
const LOCAL_NATIVE_FAMILIES = [
  /qwen\s*2\.5/,
  /qwen\s*3/,
  /llama-?3\.[123]/,
  /\bmistral\b/,
  /\bmixtral\b/,
  /command-?r/,
  /\bhermes\b/,
  /firefunction/,
  /functionary/,
];

/** Below this parameter count (in billions) local models are unreliable at native tools. */
const MIN_NATIVE_LOCAL_PARAMS_B = 7;

/** Parse a parameter size like `…:1.5b` / `…-8b` / `70B` into billions, or null. */
export function parseModelParamsB(modelId: string): number | null {
  const match = /(\d+(?:\.\d+)?)\s*b\b/i.exec(modelId);
  return match ? Number(match[1]) : null;
}

function localSupportsNativeTools(modelId: string): boolean {
  const id = modelId.toLowerCase();
  const sizeB = parseModelParamsB(id);
  if (sizeB !== null && sizeB < MIN_NATIVE_LOCAL_PARAMS_B) return false;
  return LOCAL_NATIVE_FAMILIES.some((re) => re.test(id));
}

/**
 * Resolve the tool mode for a model. See module doc for precedence. Unknown
 * providers are treated as hosted/native (most custom endpoints are OpenAI-compatible
 * hosted services).
 */
export function resolveToolMode(input: ResolveToolModeInput): ToolMode {
  if (input.override === 'native' || input.override === 'prompt') return input.override;
  if (input.capabilityNativeTools === true) return 'native';
  if (input.capabilityNativeTools === false) return 'prompt';

  const provider = input.providerId.trim().toLowerCase();
  if (HOSTED_NATIVE_PROVIDERS.has(provider)) return 'native';
  if (LOCAL_PROVIDERS.has(provider)) {
    return localSupportsNativeTools(input.modelId) ? 'native' : 'prompt';
  }
  return 'native';
}

/** Parse the `ORIA_MODEL_TOOL_MODE` env value into an override, if valid. */
export function toolModeOverrideFromEnv(value: string | undefined): ToolMode | undefined {
  if (value === 'native' || value === 'prompt') return value;
  return undefined;
}
