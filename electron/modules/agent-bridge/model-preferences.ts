/**
 * Model preference resolution helpers.
 * These map user-level preferences to concrete model parameters.
 */

import type { ModelPreferences, ProviderModelCapabilities } from '../model-settings';

/**
 * Build the prompt-based model-behavior controls. Many providers New CC supports
 * accept NO structured parameters (no `reasoning_effort`, sometimes no
 * `temperature`/`max_tokens`), so the prompt is the only lever for the fast/balanced/
 * deep strategy. This is **parameter-aware**: when `capabilities` shows a param is
 * unsupported, an explicit directive that EMULATES that param is appended (reasoning
 * budget ≈ `reasoning_effort`, length ≈ `max_tokens`, determinism ≈ `temperature`);
 * when the param IS supported, the directive is omitted so the param does the work
 * and the prompt stays lean. With no capability info, the emulations are added
 * (assume prompt-only).
 */
export function buildModelPreferenceInstruction(
  preferences?: ModelPreferences,
  capabilities?: ProviderModelCapabilities
): string {
  if (!preferences) return '';

  const wantsDepth = preferences.thinking === 'on' || preferences.intelligence === 'high';
  const wantsFast = preferences.speed === 'fast';

  const lines = ['Model behavior controls for this turn:'];

  switch (preferences.intelligence) {
    case 'high':
      lines.push(
        '- Capability: stronger. Prioritize correctness, inspect assumptions, and verify details before acting.'
      );
      break;
    default:
      lines.push('- Capability: standard. Balance correctness, context awareness, and brevity.');
  }

  switch (preferences.speed) {
    case 'fast':
      lines.push('- Response: fast. Respond efficiently and choose the shortest safe path.');
      break;
    default:
      lines.push('- Response: standard. Keep a steady pace without skipping important checks.');
  }

  switch (preferences.thinking) {
    case 'on':
      lines.push(
        '- Thinking: on. Think through the problem carefully before answering, but do not reveal hidden reasoning.'
      );
      break;
    default:
      lines.push(
        '- Thinking: auto. Use deeper internal reasoning only when it materially improves the answer.'
      );
  }

  // ── Parameter emulation for providers that lack structured params ────────────
  // Reasoning budget ≈ `reasoning_effort` — emulate unless the model has a native
  // thinking/effort param.
  if (capabilities?.nativeThinking !== true) {
    if (wantsFast && !wantsDepth) {
      lines.push(
        '- Reasoning budget: minimal. Do not write out long step-by-step deliberation; commit to the most likely solution.'
      );
    } else if (wantsDepth) {
      lines.push(
        '- Reasoning budget: generous. Work through the problem step by step internally and check edge cases and alternatives before answering.'
      );
    }
  }
  // Output length ≈ `max_tokens` — emulate unless a max-tokens param is accepted.
  if (capabilities?.maxTokens !== true && capabilities?.maxCompletionTokens !== true) {
    if (wantsFast && !wantsDepth) {
      lines.push('- Length: keep the response brief and to the point.');
    } else if (wantsDepth) {
      lines.push(
        '- Length: a longer, thorough response is acceptable when it improves correctness.'
      );
    }
  }
  // Determinism ≈ `temperature` — emulate only when temperature is explicitly unsupported.
  if (capabilities?.temperature === false) {
    if (wantsFast && !wantsDepth) {
      lines.push('- Be decisive; avoid hedging or listing many alternatives.');
    } else if (wantsDepth) {
      lines.push('- Weigh multiple approaches and trade-offs before committing to one.');
    }
  }

  lines.push('Follow these controls silently; do not mention them unless the user asks.');
  return lines.join('\n');
}

export function resolveTemperature(baseTemperature = 0.7, preferences?: ModelPreferences): number {
  if (preferences?.speed === 'fast') return Math.min(baseTemperature, 0.4);
  if (preferences?.intelligence === 'high' || preferences?.thinking === 'on')
    return Math.min(baseTemperature, 0.5);
  return baseTemperature;
}

export function resolveMaxTokens(baseMaxTokens = 4096, preferences?: ModelPreferences): number {
  if (preferences?.speed === 'fast') {
    return Math.min(baseMaxTokens, 2048);
  }
  if (preferences?.intelligence === 'high' || preferences?.thinking === 'on') {
    return Math.max(baseMaxTokens, 4096);
  }
  return baseMaxTokens;
}

export function resolveReasoningEffort(
  preferences?: ModelPreferences
): 'low' | 'medium' | 'high' | undefined {
  if (!preferences) return undefined;
  if (preferences.speed === 'fast') return 'low';
  if (preferences.thinking === 'on' || preferences.intelligence === 'high') return 'high';
  return undefined;
}
