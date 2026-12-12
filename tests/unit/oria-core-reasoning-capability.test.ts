import { afterEach, describe, expect, it } from 'vitest';
import {
  clearRejectedReasoningEfforts,
  hasRejectedReasoningEffort,
  isReasoningEffortRejection,
  mapReasoningIntent,
  markReasoningEffortRejected,
  reasoningIntentFromEffort,
  reasoningOptions,
  resolveReasoningCapability,
} from '../../src/modules/oria-shell/model/reasoningCapability';

const model = (id: string, reasoningEfforts?: PublicOriaCoreModelOption['reasoningEfforts']) => ({
  provider: 'custom-a',
  model: id,
  ...(reasoningEfforts ? { reasoningEfforts } : {}),
});

afterEach(() => clearRejectedReasoningEfforts());

describe('adaptive Hermes reasoning capability', () => {
  it('honors nonempty Gateway efforts before family inference, even for a fixed family', () => {
    expect(resolveReasoningCapability(model('deepseek-r1', ['low', 'high']))).toEqual({
      kind: 'tiered',
      source: 'gateway',
      efforts: ['low', 'high'],
    });
    expect(resolveReasoningCapability(model('unregistered', ['none', 'high']))).toEqual({
      kind: 'binary',
      source: 'gateway',
      efforts: ['none', 'high'],
    });
  });

  it.each(['deepseek-r1', 'deepseek/deepseek-r1-0528', 'qwen/qwq-32b'])(
    'keeps %s fixed without a configurable parameter',
    (id) => {
      expect(resolveReasoningCapability(model(id))).toEqual({
        kind: 'fixed',
        source: 'registry',
        efforts: [],
      });
    }
  );

  it.each([
    'qwen3-235b-a22b',
    'Qwen/Qwen3-32B',
    'deepseek-v3.2',
    'z-ai/glm-4.5-air',
    'moonshotai/kimi-k2-thinking',
    'xiaomi/mimo-v2-thinking',
  ])('infers binary %s with missing and empty metadata', (id) => {
    for (const input of [model(id), model(id, [])]) {
      expect(resolveReasoningCapability(input)).toEqual({
        kind: 'binary',
        source: 'registry',
        efforts: ['none', 'medium'],
      });
    }
  });

  it.each([
    'gpt-5.1',
    'anthropic/claude-3-7-sonnet',
    'claude-4',
    'claude-opus-4-1',
    'claude-sonnet-4-5',
    'google/gemini-2.5-pro',
    'gemini-3-pro',
  ])('infers tiered %s without metadata', (id) => {
    expect(resolveReasoningCapability(model(id))).toEqual({
      kind: 'tiered',
      source: 'registry',
      efforts: ['none', 'low', 'medium', 'high'],
    });
  });

  it.each(['o1', 'openai/o3-mini', 'o4-mini'])(
    'maps off to the lowest supported effort for %s',
    (id) => {
      const capability = resolveReasoningCapability(model(id));
      expect(capability).toEqual({
        kind: 'tiered',
        source: 'registry',
        efforts: ['low', 'medium', 'high'],
      });
      expect(mapReasoningIntent('off', capability)).toBe('low');
    }
  );

  it.each(['gpt-4o', 'qwen2.5', 'unknown', 'not-gpt-5', 'o10', 'claude-3-5-sonnet'])(
    'hides unsupported %s',
    (id) => {
      expect(resolveReasoningCapability(model(id)).kind).toBe('unsupported');
    }
  );

  it('lets an exact provider and model rejection override Gateway metadata until cleared', () => {
    const rejected = model('gpt-5', ['low', 'high']);
    markReasoningEffortRejected(rejected);
    expect(hasRejectedReasoningEffort(rejected)).toBe(true);
    expect(resolveReasoningCapability(rejected)).toEqual({
      kind: 'unsupported',
      source: 'rejected',
      efforts: [],
    });
    expect(resolveReasoningCapability({ ...rejected, provider: 'custom-b' }).kind).toBe('tiered');
    expect(resolveReasoningCapability({ ...rejected, model: 'gpt-5.1' }).kind).toBe('tiered');
    clearRejectedReasoningEfforts(rejected);
    expect(resolveReasoningCapability(rejected).kind).toBe('tiered');
  });

  it('detects rejected reasoning parameters without confusing normal provider failures', () => {
    expect(isReasoningEffortRejection(new Error("Unsupported parameter: 'reasoning_effort'"))).toBe(
      true
    );
    expect(
      isReasoningEffortRejection({
        error: { message: 'reasoning_effort is not supported with this model' },
      })
    ).toBe(true);
    expect(isReasoningEffortRejection({ message: 'Unknown argument reasoning_effort' })).toBe(true);
    expect(isReasoningEffortRejection('invalid API key')).toBe(false);
    expect(isReasoningEffortRejection('rate limit while using reasoning_effort')).toBe(false);
    expect(isReasoningEffortRejection('unsupported temperature')).toBe(false);
    expect(
      isReasoningEffortRejection(
        'Invalid parameter reasoning_effort: supported values are low, medium, high'
      )
    ).toBe(false);
    expect(
      isReasoningEffortRejection(
        "Unsupported value: 'reasoning_effort' does not support 'none' with this model"
      )
    ).toBe(false);
    expect(
      isReasoningEffortRejection({
        error: {
          code: 'unsupported_value',
          param: 'reasoning_effort',
          message: 'Unsupported reasoning_effort',
        },
      })
    ).toBe(false);
  });

  it('maps preserved intent to the nearest exact supported effort and omits fixed parameters', () => {
    const binary = resolveReasoningCapability(model('qwen3'));
    const tiered = resolveReasoningCapability(model('gpt-5', ['minimal', 'medium', 'max']));
    expect(mapReasoningIntent('off', binary)).toBe('none');
    expect(mapReasoningIntent('deep', binary)).toBe('medium');
    expect(mapReasoningIntent('light', tiered)).toBe('minimal');
    expect(mapReasoningIntent('deep', tiered)).toBe('max');
    expect(mapReasoningIntent('off', tiered)).toBe('minimal');
    expect(mapReasoningIntent('deep', resolveReasoningCapability(model('qwq')))).toBeNull();
    expect(reasoningIntentFromEffort('ultra')).toBe('deep');
    expect(reasoningIntentFromEffort('none')).toBe('off');
  });

  it('normalizes UI options while retaining supported wire values', () => {
    expect(
      reasoningOptions(
        resolveReasoningCapability(model('custom', ['none', 'minimal', 'medium', 'max'])),
        'zh'
      )
    ).toEqual([
      { effort: 'none', label: '关闭' },
      { effort: 'minimal', label: '最低' },
      { effort: 'medium', label: '中' },
      { effort: 'max', label: '最高' },
    ]);
    expect(reasoningOptions(resolveReasoningCapability(model('qwen3')), 'en')).toEqual([
      { effort: 'none', label: 'Off' },
      { effort: 'medium', label: 'On' },
    ]);
  });

  it('exposes all wire values even when they share a reasoning intent', () => {
    expect(
      reasoningOptions(
        resolveReasoningCapability(model('custom', ['low', 'minimal', 'xhigh', 'max'])),
        'en'
      )
    ).toEqual([
      { effort: 'minimal', label: 'Minimal' },
      { effort: 'low', label: 'Low' },
      { effort: 'xhigh', label: 'Extra high' },
      { effort: 'max', label: 'Max' },
    ]);
  });
});
