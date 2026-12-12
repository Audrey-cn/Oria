import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OriaCoreProfileReasoningControl } from '../../src/features/model-management/ui/OriaCoreProfileReasoningControl';
import {
  clearRejectedReasoningEfforts,
  hasRejectedReasoningEffort,
  markReasoningEffortRejected,
  type OriaCoreReasoningEffort,
  type OriaCoreReasoningModel,
} from '../../src/shared/lib/oria-core/reasoningCapability';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((accept, decline) => {
    resolve = accept;
    reject = decline;
  });
  return { promise, resolve, reject };
}

describe('adaptive Profile reasoning control', () => {
  let renderer: RenderedTree | undefined;
  const describeProfile =
    vi.fn<() => Promise<{ reasoningEffort?: OriaCoreReasoningEffort | null }>>();
  const configureProfile = vi.fn(async () => ({ ok: true, applied: { reasoning: true } }));
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('electronAPI', undefined);
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: { oriaCore: { describeProfile, configureProfile } },
    });
    describeProfile.mockReset().mockResolvedValue({ reasoningEffort: 'high' });
    configureProfile.mockReset().mockResolvedValue({ ok: true, applied: { reasoning: true } });
  });
  afterEach(() => {
    act(() => renderer?.unmount());
    renderer = undefined;
    clearRejectedReasoningEfforts();
    vi.unstubAllGlobals();
  });

  async function render(
    model: OriaCoreReasoningModel,
    language: 'en' | 'zh' = 'en',
    selectedProfile = 'writer'
  ) {
    await act(async () => {
      const view = (
        <OriaCoreProfileReasoningControl
          selectedProfile={selectedProfile}
          model={model}
          language={language}
          disabled={false}
        />
      );
      if (renderer) renderer.update(view);
      else renderer = create(view);
    });
  }

  function effort(effort: OriaCoreReasoningEffort) {
    return renderer!.root.findByProps({ 'data-model-reasoning-effort': effort });
  }

  async function select(value: OriaCoreReasoningEffort) {
    await act(async () => effort(value).props.onClick());
  }

  it('renders the active effort within a segmented track', async () => {
    await render({ provider: 'custom', model: 'gpt-5' });
    const track = renderer!.root.findByProps({ 'data-model-reasoning-track': true });
    expect(track.findByProps({ 'data-model-reasoning-effort': 'high' }).props['aria-pressed']).toBe(
      true
    );
  });

  it('renders binary fallback and persists the exact off value to the selected Profile', async () => {
    await render({ provider: 'custom', model: 'qwen3-32b' }, 'zh');
    expect(renderer!.root.findByProps({ role: 'group' }).props['aria-label']).toBe(
      '新对话默认思考等级'
    );
    expect(renderer!.root.findByProps({ role: 'group' }).props['aria-description']).toBe(
      '当前模型只能开启或关闭思考。切换到支持多档推理的模型后，可以选择思考等级。此设置仅影响新对话，已有对话保留各自的设置。'
    );
    const off = renderer!.root.findByProps({ 'data-model-reasoning-effort': 'none' });
    expect(off.children).toEqual(['关']);
    await act(async () => off.props.onClick());
    expect(configureProfile).toHaveBeenLastCalledWith({
      profile: 'writer',
      reasoningEffort: 'none',
    });
  });

  it.each([null, undefined])(
    'highlights thinking on for an unset binary Profile default (%s)',
    async (reasoningEffort) => {
      describeProfile.mockResolvedValueOnce({ reasoningEffort });
      await render({ provider: 'custom', model: 'qwen3-32b' }, 'zh');

      expect(effort('medium').props['aria-pressed']).toBe(true);
      expect(effort('medium').children).toEqual(['开']);
      expect(effort('none').props['aria-pressed']).toBe(false);
      expect(configureProfile).not.toHaveBeenCalled();
    }
  );

  it.each([null, undefined])(
    'highlights medium for an unset multi-tier Profile default (%s)',
    async (reasoningEffort) => {
      describeProfile.mockResolvedValueOnce({ reasoningEffort });
      await render({ provider: 'custom', model: 'gpt-5' }, 'zh');

      expect(effort('medium').props['aria-pressed']).toBe(true);
      expect(effort('medium').children).toEqual(['中']);
      expect(effort('none').props['aria-pressed']).toBe(false);
      expect(configureProfile).not.toHaveBeenCalled();
    }
  );

  it.each(['qwen3-32b', 'gpt-5'])(
    'preserves an explicitly disabled Profile default for %s',
    async (model) => {
      describeProfile.mockResolvedValueOnce({ reasoningEffort: 'none' });
      await render({ provider: 'custom', model });

      expect(effort('none').props['aria-pressed']).toBe(true);
      expect(effort('medium').props['aria-pressed']).toBe(false);
      expect(configureProfile).not.toHaveBeenCalled();
    }
  );

  it('keeps an unset default as a display fallback when switching models', async () => {
    describeProfile.mockResolvedValue({ reasoningEffort: null });
    await render({ provider: 'custom', model: 'qwen3-32b' });
    await render({ provider: 'custom', model: 'gpt-5' });

    expect(effort('medium').props['aria-pressed']).toBe(true);
    expect(configureProfile).not.toHaveBeenCalled();
  });

  it('explains binary model capability and new-chat defaults in English', async () => {
    await render({ provider: 'custom', model: 'qwen3-32b' });
    expect(renderer!.root.findByProps({ role: 'group' }).props['aria-description']).toBe(
      'This model lets you turn thinking on or off. Models with multiple effort levels show all available options. This default applies to new conversations. Existing chats keep their own setting.'
    );
  });

  it('explains that the default applies to new conversations in English', async () => {
    await render({ provider: 'custom', model: 'gpt-5' });
    expect(renderer!.root.findByProps({ role: 'group' }).props['aria-label']).toBe(
      'Default thinking effort (new conversations)'
    );
    expect(renderer!.root.findByProps({ role: 'group' }).props['aria-description']).toBe(
      'This default applies to new conversations. Existing chats keep their own setting.'
    );
  });

  it.each([
    { ok: false, applied: { reasoning: false } },
    { ok: true, applied: { reasoning: false } },
  ])('keeps the confirmed selection after a rejected save receipt: %j', async (receipt) => {
    const model = { provider: 'custom', model: 'gpt-5' };
    await render(model);
    configureProfile.mockResolvedValueOnce(receipt);
    await select('none');

    expect(effort('high').props['aria-pressed']).toBe(true);
    expect(effort('none').props['aria-pressed']).toBe(false);
    expect(effort('none').props.disabled).toBe(false);
    expect(renderer!.root.findByProps({ role: 'alert' }).children).toEqual([
      'Default thinking effort was not saved. Please try again.',
    ]);
    expect(hasRejectedReasoningEffort(model)).toBe(false);

    await select('none');
    expect(effort('none').props['aria-pressed']).toBe(true);
    expect(renderer!.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
  });

  it.each([
    new Error('reasoning_effort is not supported'),
    { error: { message: 'unknown parameter reasoning_effort' } },
  ])('keeps the control available when configureProfile throws: %j', async (cause) => {
    const model = { provider: 'custom', model: 'gpt-5' };
    await render(model, 'zh');
    configureProfile.mockRejectedValueOnce(cause);
    await select('low');

    expect(effort('high').props['aria-pressed']).toBe(true);
    expect(effort('low').props.disabled).toBe(false);
    expect(renderer!.root.findByProps({ role: 'alert' }).children).toEqual([
      '默认思考等级未保存，请重试。',
    ]);
    expect(hasRejectedReasoningEffort(model)).toBe(false);

    await select('low');
    expect(effort('low').props['aria-pressed']).toBe(true);
    expect(renderer!.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
  });

  it.each(['receipt', 'throw'] as const)(
    'retains the target Profile value when model-switch mapping fails with a %s',
    async (failure) => {
      const binary = { provider: 'custom', model: 'qwen3-32b' };
      await render({ provider: 'custom', model: 'gpt-5' });
      describeProfile.mockResolvedValueOnce({ reasoningEffort: 'none' });
      if (failure === 'receipt')
        configureProfile.mockResolvedValueOnce({ ok: false, applied: { reasoning: false } });
      else configureProfile.mockRejectedValueOnce(new Error('unsupported reasoning_effort'));

      await render(binary);

      expect(effort('none').props['aria-pressed']).toBe(true);
      expect(effort('medium').props['aria-pressed']).toBe(false);
      expect(effort('medium').props.disabled).toBe(false);
      expect(renderer!.root.findByProps({ role: 'alert' }).children).toEqual([
        'Default thinking effort was not saved. Please try again.',
      ]);
      expect(hasRejectedReasoningEffort(binary)).toBe(false);

      await render({
        provider: 'custom',
        model: 'third',
        reasoningEfforts: ['low', 'medium', 'max'],
      });
      expect(effort('max').props['aria-pressed']).toBe(true);
    }
  );

  it('leaves no tier selected when the confirmed value is unavailable after mapping fails', async () => {
    await render({ provider: 'custom', model: 'gpt-5' });
    configureProfile.mockRejectedValueOnce(new Error('unsupported reasoning_effort'));
    await render({ provider: 'custom', model: 'qwen3-32b' });

    expect(effort('none').props['aria-pressed']).toBe(false);
    expect(effort('medium').props['aria-pressed']).toBe(false);
    expect(renderer!.root.findAllByProps({ role: 'alert' })).toHaveLength(1);

    await select('medium');
    expect(effort('medium').props['aria-pressed']).toBe(true);
    expect(renderer!.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
  });

  it('ignores a stale Profile description after switching Profiles', async () => {
    const oldDescription = deferred<{ reasoningEffort: OriaCoreReasoningEffort }>();
    describeProfile.mockReturnValueOnce(oldDescription.promise);
    await render({ provider: 'custom', model: 'gpt-5' });
    describeProfile.mockResolvedValueOnce({ reasoningEffort: 'low' });
    await render({ provider: 'custom', model: 'gpt-5' }, 'en', 'reviewer');

    await act(async () => oldDescription.resolve({ reasoningEffort: 'high' }));

    expect(effort('low').props['aria-pressed']).toBe(true);
    expect(effort('high').props['aria-pressed']).toBe(false);
    expect(configureProfile).not.toHaveBeenCalled();
  });

  it.each([
    ['Profile', 'success'],
    ['Profile', 'rejection'],
    ['model', 'success'],
    ['model', 'rejection'],
  ] as const)(
    'ignores stale manual-save receipts after a %s switch (%s)',
    async (target, receipt) => {
      const original = { provider: 'custom', model: 'gpt-5' };
      const oldSave = deferred<{ ok: boolean; applied: { reasoning: boolean } }>();
      await render(original);
      configureProfile.mockReturnValueOnce(oldSave.promise);
      await select('low');
      describeProfile.mockResolvedValueOnce({ reasoningEffort: 'medium' });
      await render(
        { provider: 'custom', model: target === 'model' ? 'qwen3-32b' : 'gpt-5' },
        'en',
        target === 'Profile' ? 'reviewer' : 'writer'
      );

      await act(async () => {
        if (receipt === 'success') oldSave.resolve({ ok: true, applied: { reasoning: true } });
        else oldSave.reject(new Error('unsupported reasoning_effort'));
      });

      expect(effort('medium').props['aria-pressed']).toBe(true);
      expect(effort('medium').props.disabled).toBe(false);
      expect(renderer!.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
      expect(hasRejectedReasoningEffort(original)).toBe(false);
    }
  );

  it.each(['success', 'rejection'] as const)(
    'ignores stale model-mapping %s receipts after switching Profiles',
    async (receipt) => {
      const binary = { provider: 'custom', model: 'qwen3-32b' };
      const oldSave = deferred<{ ok: boolean; applied: { reasoning: boolean } }>();
      await render({ provider: 'custom', model: 'gpt-5' });
      describeProfile.mockResolvedValueOnce({ reasoningEffort: 'none' });
      configureProfile.mockReturnValueOnce(oldSave.promise);
      await render(binary);
      describeProfile.mockResolvedValueOnce({ reasoningEffort: 'low' });
      await render({ provider: 'custom', model: 'gpt-5' }, 'en', 'reviewer');

      await act(async () => {
        if (receipt === 'success') oldSave.resolve({ ok: true, applied: { reasoning: true } });
        else oldSave.reject(new Error('unsupported reasoning_effort'));
      });

      expect(effort('low').props['aria-pressed']).toBe(true);
      expect(renderer!.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
      expect(hasRejectedReasoningEffort(binary)).toBe(false);
    }
  );

  it('hides fixed, unsupported, and newly rejected routes', async () => {
    await render({ provider: 'custom', model: 'deepseek-r1' });
    expect(renderer!.toJSON()).toBeNull();
    await render({ provider: 'custom', model: 'gpt-4o' });
    expect(renderer!.toJSON()).toBeNull();
    const supported = { provider: 'custom', model: 'gpt-5' };
    await render(supported);
    expect(renderer!.root.findAllByProps({ 'data-model-reasoning-effort': 'high' })).toHaveLength(
      1
    );
    act(() => markReasoningEffortRejected(supported));
    expect(renderer!.toJSON()).toBeNull();
  });

  it('preserves deep intent through a binary model and maps it back to the exact target tier', async () => {
    await render({ provider: 'custom', model: 'gpt-5' });
    await render({ provider: 'custom', model: 'qwen3-32b' });
    expect(configureProfile).toHaveBeenLastCalledWith({
      profile: 'writer',
      reasoningEffort: 'medium',
    });
    await render({
      provider: 'custom',
      model: 'third',
      reasoningEfforts: ['low', 'medium', 'max'],
    });
    expect(configureProfile).toHaveBeenLastCalledWith({
      profile: 'writer',
      reasoningEffort: 'max',
    });
    expect(
      renderer!.root.findByProps({ 'data-model-reasoning-effort': 'max' }).props['aria-pressed']
    ).toBe(true);
  });
});
