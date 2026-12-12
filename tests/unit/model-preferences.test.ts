import { describe, expect, it } from 'vitest';
import {
  buildModelPreferenceInstruction,
  resolveTemperature,
  resolveMaxTokens,
  resolveReasoningEffort,
} from '../../electron/modules/agent-bridge/model-preferences';
import type { ModelPreferences } from '../../electron/modules/model-settings';

const defaults: ModelPreferences = {
  intelligence: 'standard',
  speed: 'standard',
  thinking: 'auto',
};

function prefs(overrides: Partial<ModelPreferences> = {}): ModelPreferences {
  return { ...defaults, ...overrides };
}

// ── buildModelPreferenceInstruction ────────────────────────────────────

describe('buildModelPreferenceInstruction', () => {
  it('returns empty string for undefined preferences', () => {
    expect(buildModelPreferenceInstruction()).toBe('');
  });

  it('returns instruction with standard defaults', () => {
    const result = buildModelPreferenceInstruction(prefs());
    expect(result).toContain('Model behavior controls');
    expect(result).toContain('Capability: standard');
    expect(result).toContain('Response: standard');
    expect(result).toContain('Thinking: auto');
  });

  it('includes high intelligence instruction', () => {
    const result = buildModelPreferenceInstruction(prefs({ intelligence: 'high' }));
    expect(result).toContain('Capability: stronger');
    expect(result).toContain('correctness');
  });

  it('includes fast speed instruction', () => {
    const result = buildModelPreferenceInstruction(prefs({ speed: 'fast' }));
    expect(result).toContain('Response: fast');
    expect(result).toContain('efficiently');
  });

  it('includes thinking on instruction', () => {
    const result = buildModelPreferenceInstruction(prefs({ thinking: 'on' }));
    expect(result).toContain('Thinking: on');
    expect(result).toContain('Think through');
  });

  it('includes silence directive', () => {
    const result = buildModelPreferenceInstruction(prefs({ intelligence: 'high' }));
    expect(result).toContain('Follow these controls silently');
  });

  // ── parameter emulation (providers without structured params) ──────────
  it('emulates reasoning_effort + max_tokens via prompt when params are absent', () => {
    const fast = buildModelPreferenceInstruction(prefs({ speed: 'fast' }));
    expect(fast).toContain('Reasoning budget: minimal');
    expect(fast).toContain('Length: keep the response brief');

    const deep = buildModelPreferenceInstruction(prefs({ intelligence: 'high', thinking: 'on' }));
    expect(deep).toContain('Reasoning budget: generous');
    expect(deep).toContain('Length: a longer, thorough response');
  });

  it('emulates determinism only when temperature is explicitly unsupported', () => {
    const without = buildModelPreferenceInstruction(prefs({ speed: 'fast' }));
    expect(without).not.toContain('Be decisive');
    const tempUnsupported = buildModelPreferenceInstruction(prefs({ speed: 'fast' }), {
      temperature: false,
    });
    expect(tempUnsupported).toContain('Be decisive');
  });

  it('omits emulation when the provider natively supports the params (lean prompt)', () => {
    const deep = buildModelPreferenceInstruction(prefs({ intelligence: 'high', thinking: 'on' }), {
      nativeThinking: true,
      maxTokens: true,
      temperature: true,
    });
    expect(deep).not.toContain('Reasoning budget');
    expect(deep).not.toContain('Length:');
    // the base capability/thinking directives are still present
    expect(deep).toContain('Capability: stronger');
    expect(deep).toContain('Thinking: on');
  });

  it('does not add fast/deep emulation lines for the balanced strategy', () => {
    const balanced = buildModelPreferenceInstruction(prefs());
    expect(balanced).not.toContain('Reasoning budget');
    expect(balanced).not.toContain('Length:');
  });
});

// ── resolveTemperature ─────────────────────────────────────────────────

describe('resolveTemperature', () => {
  it('returns default 0.7 with no preferences', () => {
    expect(resolveTemperature()).toBe(0.7);
  });

  it('returns custom base temperature', () => {
    expect(resolveTemperature(1.0)).toBe(1.0);
  });

  it('caps at 0.4 for fast speed', () => {
    expect(resolveTemperature(0.7, prefs({ speed: 'fast' }))).toBe(0.4);
  });

  it('caps at 0.4 even if base is lower', () => {
    expect(resolveTemperature(0.2, prefs({ speed: 'fast' }))).toBe(0.2);
  });

  it('caps at 0.5 for high intelligence', () => {
    expect(resolveTemperature(0.7, prefs({ intelligence: 'high' }))).toBe(0.5);
  });

  it('caps at 0.5 for thinking on', () => {
    expect(resolveTemperature(0.7, prefs({ thinking: 'on' }))).toBe(0.5);
  });

  it('returns base for standard preferences', () => {
    expect(resolveTemperature(0.7, prefs())).toBe(0.7);
  });
});

// ── resolveMaxTokens ───────────────────────────────────────────────────

describe('resolveMaxTokens', () => {
  it('returns default 4096 with no preferences', () => {
    expect(resolveMaxTokens()).toBe(4096);
  });

  it('returns custom base max tokens', () => {
    expect(resolveMaxTokens(8192)).toBe(8192);
  });

  it('caps at 2048 for fast speed', () => {
    expect(resolveMaxTokens(4096, prefs({ speed: 'fast' }))).toBe(2048);
  });

  it('caps at 2048 even if base is lower', () => {
    expect(resolveMaxTokens(1024, prefs({ speed: 'fast' }))).toBe(1024);
  });

  it('ensures at least 4096 for high intelligence', () => {
    expect(resolveMaxTokens(2048, prefs({ intelligence: 'high' }))).toBe(4096);
  });

  it('keeps higher value for high intelligence', () => {
    expect(resolveMaxTokens(8192, prefs({ intelligence: 'high' }))).toBe(8192);
  });

  it('ensures at least 4096 for thinking on', () => {
    expect(resolveMaxTokens(2048, prefs({ thinking: 'on' }))).toBe(4096);
  });
});

// ── resolveReasoningEffort ─────────────────────────────────────────────

describe('resolveReasoningEffort', () => {
  it('returns undefined with no preferences', () => {
    expect(resolveReasoningEffort()).toBeUndefined();
  });

  it('returns low for fast speed', () => {
    expect(resolveReasoningEffort(prefs({ speed: 'fast' }))).toBe('low');
  });

  it('returns high for thinking on', () => {
    expect(resolveReasoningEffort(prefs({ thinking: 'on' }))).toBe('high');
  });

  it('returns high for high intelligence', () => {
    expect(resolveReasoningEffort(prefs({ intelligence: 'high' }))).toBe('high');
  });

  it('returns undefined for standard preferences', () => {
    expect(resolveReasoningEffort(prefs())).toBeUndefined();
  });
});
