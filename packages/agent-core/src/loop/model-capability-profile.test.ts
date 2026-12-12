import { describe, it, expect } from 'vitest';
import { normalizeApiWireFormat, resolveModelCapabilityProfile } from './model-capability-profile';

describe('ModelCapabilityProfile 3-layer model-agnostic resolution', () => {
  it('normalizes common API wire format aliases without vendor model hardcoding', () => {
    expect(normalizeApiWireFormat('openai-compatible')).toBe('openai-chat-completions');
    expect(normalizeApiWireFormat('openai-responses')).toBe('openai-responses');
    expect(normalizeApiWireFormat('anthropic')).toBe('anthropic-messages');
    expect(normalizeApiWireFormat('gemini')).toBe('google-gemini');
    expect(normalizeApiWireFormat('custom-weird-protocol')).toBe('unknown');
  });

  it('provides conservative wire-format baselines and honors explicit declared capabilities', () => {
    const compat = resolveModelCapabilityProfile({ wireFormat: 'openai-chat-completions' });
    expect(compat.toolCallingTier).toBe('standard');
    expect(compat.maxRecommendedTools).toBe(18);
    expect(compat.preferredEditTool).toBe('edit_file');
    expect(compat.supportsVision).toBe(false);

    const declared1M = resolveModelCapabilityProfile({
      wireFormat: 'openai-chat-completions',
      declared: {
        contextWindowTokens: 1_000_000,
        supportsVision: true,
        maxRecommendedTools: 24,
      },
    });
    expect(declared1M.contextWindowTokens).toBe(1_000_000);
    expect(declared1M.supportsVision).toBe(true);
    expect(declared1M.maxRecommendedTools).toBe(24);
    expect(declared1M.adaptedByRuntimeFeedback).toBe(false);
  });

  it('adaptively downshifts to assisted mode and caps tool budget on runtime repair feedback', () => {
    const adapted = resolveModelCapabilityProfile({
      wireFormat: 'anthropic-messages',
      runtimeFeedback: { repairCount: 2, malformedErrorCount: 0 },
    });
    expect(adapted.adaptedByRuntimeFeedback).toBe(true);
    expect(adapted.toolCallingTier).toBe('assisted');
    expect(adapted.maxRecommendedTools).toBe(16);
    expect(adapted.preferredEditTool).toBe('edit_file');

    const severe = resolveModelCapabilityProfile({
      wireFormat: 'openai-responses',
      runtimeFeedback: { repairCount: 3, malformedErrorCount: 2 },
    });
    expect(severe.supportsParallelToolCalls).toBe(false);
    expect(severe.maxRecommendedTools).toBe(16);
  });
});
