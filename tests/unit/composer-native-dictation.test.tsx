import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InputArea } from '../../src/widgets/composer/ui/InputArea';

vi.mock('../../src/shared/ui/model-selector/ModelSelector', () => ({
  ModelSelector: () => <button type="button">Model</button>,
}));
vi.mock('../../src/features/permission-settings', () => ({
  RunModeSelector: () => <button type="button">Run mode</button>,
}));
vi.mock('../../src/stores/useAppStore', () => ({
  useAppStore: (selector: (state: { settings: object }) => unknown) =>
    selector({ settings: { voiceDictationEnabled: true } }),
}));

afterEach(() => vi.unstubAllGlobals());

describe('native composer dictation feedback', () => {
  // Localized, visible feedback distinguishes permission errors from a failed start.
  it.each([
    [
      'returned failure',
      () => Promise.resolve({ ok: false, error: 'Microphone permission denied.' }),
      'Allow microphone access to use dictation',
    ],
    [
      'rejected start',
      () => Promise.reject(new Error('Speech helper could not start.')),
      'Unable to start dictation',
    ],
  ])(
    'visibly announces the cause of a %s and clears it after a successful retry',
    async (_, fail, expected) => {
      const start = vi.fn().mockImplementationOnce(fail).mockResolvedValueOnce({
        ok: true,
        transcript: 'Recovered transcript',
      });
      const onInputChange = vi.fn();
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
      vi.stubGlobal('window', {
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        electronAPI: { voiceInput: { start, isAvailable: async () => true } },
      });
      let renderer: RenderedTree | undefined;
      try {
        const initialInput = (
          <InputArea
            sessionId="native-voice-feedback"
            input=""
            isResponding={false}
            modelProvider="ollama"
            modelName="qwen2.5"
            mode="agent"
            runMode="standard"
            language="en"
            hasMessages={false}
            agentStatus="configured"
            onInputChange={onInputChange}
            onSend={vi.fn()}
            onOpenSettings={vi.fn()}
            onStop={vi.fn()}
            onSteer={vi.fn()}
          />
        );
        await act(async () => {
          renderer = create(initialInput);
        });
        const click = () =>
          renderer!.root.findByProps({ 'data-composer-action': 'voice' }).props.onClick();
        await act(async () => {
          void click();
        });
        const notices = renderer!.root.findAllByProps({ 'aria-label': 'Dictation status' });
        expect(notices).toHaveLength(1);
        const notice = notices[0];
        expect(notice.props.role).toBe('status');
        expect(notice.props['aria-live']).toBe('polite');
        expect(notice.findByType('span').children).toEqual([expected]);
        expect(notice.findAllByProps({ 'aria-label': 'Dismiss notice' })).toHaveLength(1);
        expect(
          notice
            .findAllByType('button')
            .some((button) => button.props.children === 'Open Voice Settings')
        ).toBe(expected === 'Allow microphone access to use dictation');
        expect(
          renderer!.root.findByProps({ 'data-composer-action': 'voice' }).props['aria-label']
        ).toBe('Dictate');

        await act(async () => {
          renderer!.update(<InputArea {...initialInput.props} sessionId="next-conversation" />);
        });
        expect(renderer!.root.findAllByProps({ 'aria-label': 'Dictation status' })).toHaveLength(0);

        await act(async () => {
          void click();
        });
        expect(onInputChange).toHaveBeenCalledExactlyOnceWith('Recovered transcript');
        expect(renderer!.root.findAllByProps({ 'aria-label': 'Dictation status' })).toHaveLength(0);
      } finally {
        await act(async () => renderer?.unmount());
      }
    }
  );
});
