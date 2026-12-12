import { afterEach, describe, expect, it } from 'vitest';
import { oriaCoreCapabilityRuntimeOptions } from '../../src/modules/oria-shell/hooks/useOriaCoreComposerSubmit';
import {
  clearRejectedReasoningEfforts,
  markReasoningEffortRejected,
} from '../../src/modules/oria-shell/model/reasoningCapability';

const model = (id: string): PublicOriaCoreModelOption => ({
  provider: 'custom-a',
  model: id,
  name: id,
  featured: false,
  supportsReasoning: false,
  supportsFast: true,
  contextWindow: null,
  inputPrice: null,
  outputPrice: null,
  warning: null,
});

afterEach(() => clearRejectedReasoningEfforts());

describe('composer reasoning runtime options', () => {
  it('submits a locally inferred binary effort with the exact valid value', () => {
    expect(
      oriaCoreCapabilityRuntimeOptions(model('qwen3-32b'), {
        fast: true,
        reasoningEffort: 'high',
        reasoningIntent: 'deep',
      })
    ).toEqual({ fast: true, reasoningEffort: 'medium' });
  });

  it('omits rejected and fixed model parameters without losing fast support', () => {
    const rejected = model('gpt-5');
    markReasoningEffortRejected(rejected);
    expect(
      oriaCoreCapabilityRuntimeOptions(rejected, { fast: false, reasoningEffort: 'high' })
    ).toEqual({ fast: false });
    expect(
      oriaCoreCapabilityRuntimeOptions(model('deepseek-r1'), {
        fast: false,
        reasoningEffort: 'high',
      })
    ).toEqual({ fast: false });
  });

  it('does not invent a reasoning parameter before the user selects an effort', () => {
    expect(
      oriaCoreCapabilityRuntimeOptions(model('gpt-5'), { fast: false, reasoningEffort: null })
    ).toEqual({ fast: false });
  });

  it('retains an exact Gateway tier and maps off to low when the model cannot disable reasoning', () => {
    expect(
      oriaCoreCapabilityRuntimeOptions(
        { ...model('custom'), reasoningEfforts: ['minimal', 'max'] },
        { fast: false, reasoningEffort: 'max' }
      )
    ).toEqual({ fast: false, reasoningEffort: 'max' });
    expect(
      oriaCoreCapabilityRuntimeOptions(model('o3-mini'), { fast: false, reasoningEffort: 'none' })
    ).toEqual({ fast: false, reasoningEffort: 'low' });
  });
});
