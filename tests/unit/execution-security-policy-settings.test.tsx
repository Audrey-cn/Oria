import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PermissionSettingsSection } from '../../src/features/permission-settings/ui/PermissionSettingsSection';
import { SafetySettingsSection } from '../../src/widgets/settings-shell/ui/SafetySettingsSection';

const { setRunMode, updateSettings } = vi.hoisted(() => ({
  setRunMode: vi.fn(),
  updateSettings: vi.fn(),
}));
vi.mock('../../src/stores/useAppStore', () => ({
  useAppStore: (selector: (state: unknown) => unknown) => selector({ setRunMode, updateSettings }),
}));
const safety = {
  executionPolicy: null,
  approvalsMode: 'smart',
  approvalsTimeout: 300,
  commandAllowlist: ['git status'],
};
let saveSafetyConfig: ReturnType<typeof vi.fn>;
let setEvaluatorModel: ReturnType<typeof vi.fn>;
beforeEach(() => {
  setRunMode.mockReset().mockResolvedValue({ ok: true });
  updateSettings.mockReset();
  saveSafetyConfig = vi.fn(async ({ patch }) => ({ ok: true, values: { ...safety, ...patch } }));
  setEvaluatorModel = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal(
    'window',
    Object.assign(window, {
      electronAPI: {
        oriaCore: {
          getSafetyConfig: vi.fn(async () => ({ profile: null, values: safety })),
          saveSafetyConfig,
          listModelOptions: vi.fn(async () => ({
            profile: null,
            providers: [
              {
                slug: 'ollama',
                name: 'Ollama',
                configured: true,
                models: [{ model: 'qwen2.5', name: 'Qwen 2.5' }],
              },
            ],
          })),
        },
        agent: {
          getEvaluatorModel: vi.fn(async () => ({ modelId: 'legacy-evaluator' })),
          setEvaluatorModel,
        },
        modelSettings: {
          get: vi.fn(async () => ({
            modelProvider: 'ollama',
            providers: { ollama: { models: [{ id: 'configured-mini', name: 'Configured Mini' }] } },
          })),
        },
      },
    })
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mount() {
  return render(
    <PermissionSettingsSection settings={{ language: 'en', runMode: 'standard' }} t={{}}>
      {({ onSavingChange }) => (
        <SafetySettingsSection language="en" onSavingChange={onSavingChange} />
      )}
    </PermissionSettingsSection>
  );
}

function checkpoints() {
  return document.querySelector<HTMLButtonElement>(
    '[data-safety-field="checkpointsEnabled"] [role="switch"]'
  )!;
}

describe('Execution Security Policy settings', () => {
  it.each([
    ['Strict', 'strict', 'lock'],
    ['Balanced', 'standard', 'shield-check'],
    ['Trusted', 'free', 'zap'],
  ])(
    'persists %s as a new-conversation default without rewriting native global policy',
    async (label, mode, icon) => {
      mount();
      const group = screen.getByRole('group', {
        name: 'Default security policy for new conversations',
      });
      await waitFor(() =>
        expect(within(group).getByRole('button', { name: new RegExp(label) })).toBeEnabled()
      );
      const option = within(group).getByRole('button', { name: new RegExp(label) });
      expect(option.querySelector(`.lucide-${icon}`)).toBeInTheDocument();
      fireEvent.click(option);
      await waitFor(() => expect(setRunMode).toHaveBeenCalledWith(mode));
      expect(saveSafetyConfig).not.toHaveBeenCalled();
    }
  );

  it('offers three daily defaults and confirms before making Full Auto selectable', async () => {
    await act(async () => mount());
    const group = screen.getByRole('group', {
      name: 'Default security policy for new conversations',
    });
    expect(within(group).getAllByRole('button')).toHaveLength(3);
    expect(within(group).queryByRole('button', { name: /Full Auto/ })).toBeNull();
    expect(group).toHaveTextContent('Existing conversations keep their own policy.');
    const toggle = screen.getByRole('switch', { name: 'Turbo Mode' });
    expect(
      toggle.closest('[data-settings-row]')?.querySelector('.lucide-rocket')
    ).toBeInTheDocument();
    const rows = group.querySelector('[data-settings-row-stack]')?.children;
    expect(rows).toHaveLength(4);
    expect(rows?.[3]).toContainElement(toggle);
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    const dialog = screen.getByRole('dialog', { name: 'Enable Full Auto?' });
    expect(dialog).toHaveTextContent(/without approval prompts or high-risk interception/);
    expect(updateSettings).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(updateSettings).not.toHaveBeenCalled();
    fireEvent.click(toggle);
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Enable Full Auto' })
    );
    expect(updateSettings).toHaveBeenCalledWith({ allowFullAutoMode: true });
    expect(saveSafetyConfig).not.toHaveBeenCalled();
    expect(setRunMode).not.toHaveBeenCalled();
  });

  it('disables Full Auto selection immediately without modifying a session or its default', async () => {
    render(
      <PermissionSettingsSection
        settings={{ language: 'en', runMode: 'standard', allowFullAutoMode: true }}
        t={{}}
      />
    );
    const toggle = screen.getByRole('switch', { name: 'Turbo Mode' });
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);
    expect(updateSettings).toHaveBeenCalledWith({ allowFullAutoMode: false });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(saveSafetyConfig).not.toHaveBeenCalled();
    expect(setRunMode).not.toHaveBeenCalled();
  });

  it('uses Chinese default policy and full-auto opt-in labels', async () => {
    render(<PermissionSettingsSection settings={{ language: 'zh', runMode: 'standard' }} t={{}} />);
    expect(screen.getByRole('group', { name: '新对话默认安全策略' })).toHaveTextContent(
      '现有对话不受影响'
    );
    const toggle = screen.getByRole('switch', { name: 'Turbo · 全自动模式' });
    fireEvent.click(toggle);
    expect(screen.getByRole('dialog')).toHaveTextContent('所有操作将不再请求审批或拦截高风险操作');
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(updateSettings).not.toHaveBeenCalled();
  });

  it('allows choosing a default when native safety settings are unavailable', async () => {
    window.electronAPI!.oriaCore.getSafetyConfig = vi.fn().mockRejectedValue(new Error('offline'));
    render(<PermissionSettingsSection settings={{ language: 'en', runMode: 'standard' }} t={{}} />);
    const button = screen.getByRole('button', { name: /Trusted/ });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    await waitFor(() => expect(setRunMode).toHaveBeenCalledWith('free'));
    expect(saveSafetyConfig).not.toHaveBeenCalled();
    expect(window.electronAPI!.oriaCore.getSafetyConfig).not.toHaveBeenCalled();
  });

  it.each(['reject', 'throw'] as const)(
    'preserves the previous default when its acknowledged save fails (%s)',
    async (outcome) => {
      if (outcome === 'reject')
        setRunMode.mockResolvedValueOnce({ ok: false, error: 'runtime unavailable' });
      else setRunMode.mockRejectedValueOnce(new Error('runtime unavailable'));
      mount();
      const button = screen.getByRole('button', { name: /Trusted/ });
      await waitFor(() => expect(button).toBeEnabled());
      fireEvent.click(button);
      await waitFor(() =>
        expect(screen.getByRole('alert')).toHaveTextContent('runtime unavailable')
      );
      expect(saveSafetyConfig).not.toHaveBeenCalled();
      expect(button).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByRole('button', { name: /Balanced/ })).toHaveAttribute(
        'aria-pressed',
        'true'
      );
    }
  );

  it('keeps only the command allowlist and file checkpoints behind the disclosure', async () => {
    mount();
    await screen.findByText('git status');
    const disclosure = document.querySelector('details[data-advanced-safety-rules]')!;
    expect(disclosure).not.toHaveAttribute('open');
    expect(disclosure.querySelectorAll('[role="switch"]')).toHaveLength(1);
    expect(disclosure).toHaveTextContent('Command allowlist');
    expect(disclosure).toHaveTextContent('Filesystem checkpoints');
    expect(
      within(disclosure).queryByRole('button', { name: /^(Save changes|Refresh)$/ })
    ).toBeNull();
    expect(disclosure).not.toHaveTextContent('Evaluator model');
    expect(disclosure.querySelector('input[type="number"]')).toBeNull();
    expect(window.electronAPI!.oriaCore.listModelOptions).not.toHaveBeenCalled();
    expect(window.electronAPI!.agent.getEvaluatorModel).not.toHaveBeenCalled();
  });

  it('autosaves allowlist additions and removals with optimistic rollback', async () => {
    render(<SafetySettingsSection language="en" />);
    await screen.findByText('git status');
    const input = screen.getByRole('textbox');
    const add = screen.getByRole('button', { name: 'Add', exact: true });
    fireEvent.change(input, { target: { value: 'git log' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(saveSafetyConfig).toHaveBeenNthCalledWith(1, {
      profile: null,
      patch: { commandAllowlist: ['git status', 'git log'] },
    });
    expect(screen.getByText('git log')).toBeInTheDocument();
    await waitFor(() => expect(input).toHaveValue(''));

    let rejectRemoval!: (result: unknown) => void;
    saveSafetyConfig.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          rejectRemoval = resolve;
        })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Remove git log' }));
    expect(screen.queryByText('git log')).toBeNull();
    expect(saveSafetyConfig).toHaveBeenNthCalledWith(2, {
      profile: null,
      patch: { commandAllowlist: ['git status'] },
    });
    await act(async () => rejectRemoval({ ok: false }));
    expect(screen.getByRole('alert')).toHaveTextContent('Save failed');
    expect(screen.getByText('git log')).toBeInTheDocument();
    expect(add).toBeEnabled();
  });

  it('blocks advanced writes while a default transition awaits its acknowledgement', async () => {
    let finish!: (value: unknown) => void;
    setRunMode.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    mount();
    await screen.findByRole('switch', { name: /Turbo Mode/ });
    fireEvent.click(screen.getByRole('button', { name: /Trusted/ }));
    await screen.findByText('git status');
    expect(checkpoints()).toBeDisabled();
    await act(async () => {
      finish({ ok: true });
    });
    expect(saveSafetyConfig).not.toHaveBeenCalled();
  });

  it.each(['resolve', 'reject'] as const)(
    'serializes policy changes after an advanced save %s',
    async (outcome) => {
      let finish!: (value: unknown) => void;
      let fail!: (cause: Error) => void;
      saveSafetyConfig.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            finish = resolve;
            fail = reject;
          })
      );
      mount();
      const auto = screen.getByRole('button', { name: /Trusted/ });
      await waitFor(() => expect(auto).toBeEnabled());
      await screen.findByText('git status');
      fireEvent.click(checkpoints());

      expect(auto).toBeDisabled();
      fireEvent.click(auto);
      expect(setRunMode).not.toHaveBeenCalled();
      expect(saveSafetyConfig).toHaveBeenCalledTimes(1);
      if (outcome === 'resolve')
        finish({ ok: true, values: { ...safety, checkpointsEnabled: true } });
      else fail(new Error('advanced write failed'));
      await waitFor(() => expect(auto).toBeEnabled());
      expect(checkpoints().getAttribute('aria-checked')).toBe(String(outcome === 'resolve'));
      fireEvent.click(auto);
      await waitFor(() => expect(setRunMode).toHaveBeenCalledWith('free'));
      expect(saveSafetyConfig).toHaveBeenCalledTimes(1);
      expect(saveSafetyConfig).toHaveBeenCalledWith({
        profile: null,
        patch: { checkpointsEnabled: true },
      });
    }
  );

  it('releases advanced-save coordination on unmount', async () => {
    let finish!: (value: unknown) => void;
    saveSafetyConfig.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const onSavingChange = vi.fn();
    const rendered = render(
      <SafetySettingsSection language="en" onSavingChange={onSavingChange} />
    );
    await screen.findByText('git status');
    fireEvent.click(checkpoints());

    expect(onSavingChange).toHaveBeenLastCalledWith(true);
    rendered.unmount();
    expect(onSavingChange).toHaveBeenLastCalledWith(false);
    await act(async () => {
      finish({ ok: true, values: { ...safety, checkpointsEnabled: true } });
    });
  });

  it('shows the persisted default independently from legacy native global mode', async () => {
    window.electronAPI!.oriaCore.getSafetyConfig = vi.fn(async () => ({
      profile: null,
      values: { ...safety, approvalsMode: 'manual' },
    })) as never;
    await act(async () => mount());
    expect(screen.getByRole('button', { name: /Balanced/ })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(saveSafetyConfig).not.toHaveBeenCalled();
  });

  it('presents a legacy Full Auto default as Trusted without changing existing sessions', async () => {
    render(
      <PermissionSettingsSection settings={{ language: 'en', runMode: 'full-auto' }} t={{}} />
    );
    expect(screen.getByRole('button', { name: /Trusted/ })).toHaveAttribute('aria-pressed', 'true');
    expect(setRunMode).not.toHaveBeenCalled();
    expect(saveSafetyConfig).not.toHaveBeenCalled();
  });
});
