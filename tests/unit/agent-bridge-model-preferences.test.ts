import { describe, it, expect } from 'vitest';
import {
  buildModelPreferenceInstruction,
  resolveTemperature,
  resolveMaxTokens,
  resolveReasoningEffort,
} from '@electron/modules/agent-bridge/model-preferences';

// ── buildModelPreferenceInstruction ───────────────────────────────────

describe('buildModelPreferenceInstruction', () => {
  it('returns empty string for undefined preferences', () => {
    expect(buildModelPreferenceInstruction()).toBe('');
  });

  it('includes "stronger" for high intelligence', () => {
    const result = buildModelPreferenceInstruction({
      intelligence: 'high',
      speed: 'standard',
      thinking: 'auto',
    });
    expect(result).toContain('stronger');
  });

  it('includes "standard" for standard intelligence', () => {
    const result = buildModelPreferenceInstruction({
      intelligence: 'standard',
      speed: 'standard',
      thinking: 'auto',
    });
    expect(result).toContain('standard');
  });

  it('includes "fast" for fast speed', () => {
    const result = buildModelPreferenceInstruction({
      intelligence: 'standard',
      speed: 'fast',
      thinking: 'auto',
    });
    expect(result).toContain('fast');
    expect(result).toContain('shortest safe path');
  });

  it('includes "on" for thinking on', () => {
    const result = buildModelPreferenceInstruction({
      intelligence: 'standard',
      speed: 'standard',
      thinking: 'on',
    });
    expect(result).toContain('Thinking: on');
  });

  it('includes "Think through" for thinking on', () => {
    const result = buildModelPreferenceInstruction({
      intelligence: 'standard',
      speed: 'standard',
      thinking: 'on',
    });
    expect(result).toContain('Think through');
  });

  it('always includes the silent follow instruction', () => {
    const result = buildModelPreferenceInstruction({
      intelligence: 'standard',
      speed: 'standard',
      thinking: 'auto',
    });
    expect(result).toContain('Follow these controls silently');
  });

  it('starts with Model behavior controls header', () => {
    const result = buildModelPreferenceInstruction({
      intelligence: 'standard',
      speed: 'standard',
      thinking: 'auto',
    });
    expect(result).toMatch(/^Model behavior controls/);
  });
});

// ── resolveTemperature ────────────────────────────────────────────────

describe('resolveTemperature', () => {
  it('returns base temperature when no preferences', () => {
    expect(resolveTemperature(0.7)).toBe(0.7);
  });

  it('returns base temperature for standard preferences', () => {
    expect(
      resolveTemperature(0.7, { intelligence: 'standard', speed: 'standard', thinking: 'auto' })
    ).toBe(0.7);
  });

  it('caps at 0.4 for fast speed', () => {
    expect(
      resolveTemperature(0.7, { intelligence: 'standard', speed: 'fast', thinking: 'auto' })
    ).toBe(0.4);
  });

  it('caps at 0.5 for high intelligence', () => {
    expect(
      resolveTemperature(0.7, { intelligence: 'high', speed: 'standard', thinking: 'auto' })
    ).toBe(0.5);
  });

  it('caps at 0.5 for thinking on', () => {
    expect(
      resolveTemperature(0.7, { intelligence: 'standard', speed: 'standard', thinking: 'on' })
    ).toBe(0.5);
  });

  it('fast speed takes precedence over high intelligence', () => {
    // fast returns 0.4 (min of base and 0.4), high intelligence returns 0.5 (min of base and 0.5)
    // fast is checked first in the code
    expect(resolveTemperature(0.7, { intelligence: 'high', speed: 'fast', thinking: 'on' })).toBe(
      0.4
    );
  });

  it('preserves lower base temperature', () => {
    expect(
      resolveTemperature(0.3, { intelligence: 'standard', speed: 'fast', thinking: 'auto' })
    ).toBe(0.3);
  });
});

// ── resolveMaxTokens ──────────────────────────────────────────────────

describe('resolveMaxTokens', () => {
  it('returns base max tokens when no preferences', () => {
    expect(resolveMaxTokens(4096)).toBe(4096);
  });

  it('caps at 2048 for fast speed', () => {
    expect(
      resolveMaxTokens(4096, { intelligence: 'standard', speed: 'fast', thinking: 'auto' })
    ).toBe(2048);
  });

  it('ensures at least 4096 for high intelligence', () => {
    expect(
      resolveMaxTokens(2048, { intelligence: 'high', speed: 'standard', thinking: 'auto' })
    ).toBe(4096);
  });

  it('ensures at least 4096 for thinking on', () => {
    expect(
      resolveMaxTokens(2048, { intelligence: 'standard', speed: 'standard', thinking: 'on' })
    ).toBe(4096);
  });

  it('preserves higher base for high intelligence', () => {
    expect(
      resolveMaxTokens(8192, { intelligence: 'high', speed: 'standard', thinking: 'auto' })
    ).toBe(8192);
  });

  it('preserves higher base for thinking on', () => {
    expect(
      resolveMaxTokens(8192, { intelligence: 'standard', speed: 'standard', thinking: 'on' })
    ).toBe(8192);
  });
});

// ── resolveReasoningEffort ────────────────────────────────────────────

describe('resolveReasoningEffort', () => {
  it('returns undefined when no preferences', () => {
    expect(resolveReasoningEffort()).toBeUndefined();
  });

  it('returns low for fast speed', () => {
    expect(
      resolveReasoningEffort({ intelligence: 'standard', speed: 'fast', thinking: 'auto' })
    ).toBe('low');
  });

  it('returns high for thinking on', () => {
    expect(
      resolveReasoningEffort({ intelligence: 'standard', speed: 'standard', thinking: 'on' })
    ).toBe('high');
  });

  it('returns high for high intelligence', () => {
    expect(
      resolveReasoningEffort({ intelligence: 'high', speed: 'standard', thinking: 'auto' })
    ).toBe('high');
  });

  it('returns undefined for standard preferences', () => {
    expect(
      resolveReasoningEffort({ intelligence: 'standard', speed: 'standard', thinking: 'auto' })
    ).toBeUndefined();
  });
});
