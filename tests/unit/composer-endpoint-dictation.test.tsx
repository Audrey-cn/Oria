import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InputArea } from '../../src/widgets/composer/ui/InputArea';
import type { EndpointDictationOptions } from '../../src/widgets/composer/model/endpointDictation';

const { createEndpointDictation } = vi.hoisted(() => ({
  createEndpointDictation: vi.fn(),
}));

vi.mock('../../src/widgets/composer/model/endpointDictation', () => ({
  createEndpointDictation,
}));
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

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('endpoint composer dictation feedback', () => {
  it.each(['success', 'no audio', 'no words'])('handles waveform result: %s', async (result) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const onInputChange = vi.fn();
    const onSend = vi.fn(async () => true);
    createEndpointDictation.mockImplementation((options: EndpointDictationOptions) => ({
      toggle: vi.fn(async () => options.onStatus?.({ kind: 'recording' })),
      dispose: vi.fn(),
    }));
    let renderer!: RenderedTree;
    await act(async () => {
      renderer = create(
        <InputArea
          sessionId="endpoint-hands-free"
          input=""
          isResponding={false}
          modelProvider="ollama"
          modelName="qwen2.5"
          mode="agent"
          runMode="standard"
          language="en"
          hasMessages={false}
          agentStatus="configured"
          voice={{
            endpoint: 'https://transcribe.example',
            model: 'whisper',
            apiKey: '',
            deviceId: '',
          }}
          onInputChange={onInputChange}
          onSend={onSend}
          onOpenSettings={vi.fn()}
          onStop={vi.fn()}
          onSteer={vi.fn()}
        />
      );
    });
    try {
      await act(async () =>
        renderer.root.findByProps({ 'data-composer-action': 'voice-chat' }).props.onClick()
      );
      const options = createEndpointDictation.mock.lastCall?.[0] as EndpointDictationOptions;
      expect(options.handsFree).toBe(true);
      if (result !== 'success') {
        await act(async () => {
          if (result === 'no audio') {
            options.onStatus?.({ kind: 'startError', detail: 'No audio captured.' });
          } else {
            options.onStatus?.({ kind: 'transcribeError', detail: 'Empty transcript returned.' });
            options.onStatus?.({ kind: 'idle' });
          }
        });
        const notice = renderer.root.findByProps({ 'aria-label': 'Dictation status' });
        expect(notice.findByType('span').children.join('')).toContain(
          result === 'no audio' ? 'No audio was recorded' : 'No speech was recognized'
        );
        expect(onInputChange).not.toHaveBeenCalled();
        expect(onSend).not.toHaveBeenCalled();
        return;
      }
      await act(async () => options.onTranscript?.('Endpoint prompt'));
      expect(onInputChange).toHaveBeenCalledExactlyOnceWith('Endpoint prompt');
      expect(onSend).toHaveBeenCalledExactlyOnceWith(undefined, [], undefined, 'Endpoint prompt');
    } finally {
      await act(async () => renderer.unmount());
    }
  });

  it.each([
    { phase: 'start', cleanupFails: false },
    { phase: 'stop', cleanupFails: false },
    { phase: 'stop', cleanupFails: true },
  ])(
    'announces a rejected $phase toggle and allows retry (cleanup fails=$cleanupFails)',
    async ({ phase, cleanupFails }) => {
      const dispose = vi.fn();
      if (cleanupFails) {
        dispose.mockImplementationOnce(() => {
          throw new Error('Recorder cleanup failed.');
        });
      }
      let first = true;
      createEndpointDictation.mockImplementation((options: EndpointDictationOptions) => {
        const toggle = vi.fn(async () => {
          if (first) {
            if (phase === 'stop' && toggle.mock.calls.length === 1) {
              options.onStatus?.({ kind: 'recording' });
              return;
            }
            first = false;
            throw new Error(`Recorder ${phase} failed.`);
          }
          options.onStatus?.({ kind: 'recording' });
        });
        return { toggle, dispose };
      });
      vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
      vi.stubGlobal('window', {
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      });
      let renderer: RenderedTree | undefined;
      try {
        await act(async () => {
          renderer = create(
            <InputArea
              sessionId="endpoint-voice-feedback"
              input=""
              isResponding={false}
              modelProvider="ollama"
              modelName="qwen2.5"
              mode="agent"
              runMode="standard"
              language="en"
              hasMessages={false}
              agentStatus="configured"
              voice={{
                endpoint: 'https://transcribe.example/v1/audio/transcriptions',
                model: 'whisper',
                apiKey: '',
                deviceId: '',
              }}
              onInputChange={vi.fn()}
              onSend={vi.fn()}
              onOpenSettings={vi.fn()}
              onStop={vi.fn()}
              onSteer={vi.fn()}
            />
          );
        });
        const click = () =>
          renderer!.root.findByProps({ 'data-composer-action': 'voice' }).props.onClick();
        if (phase === 'stop') await act(async () => void click());
        await act(async () => void click());

        const notice = renderer!.root.findByProps({ 'aria-label': 'Dictation status' });
        expect(notice.props.role).toBe('status');
        expect(notice.findByType('span').children).toEqual([
          phase === 'start' ? 'Unable to start dictation' : 'Unable to transcribe audio',
        ]);
        expect(notice.findAllByProps({ 'aria-label': 'Dismiss notice' })).toHaveLength(1);
        expect(
          renderer!.root.findByProps({ 'data-composer-action': 'voice' }).props[
            'data-voice-listening'
          ]
        ).toBe('false');
        expect(dispose).toHaveBeenCalledOnce();

        await act(async () => void click());
        expect(
          renderer!.root.findByProps({ 'data-composer-action': 'voice' }).props[
            'data-voice-listening'
          ]
        ).toBe('true');
        expect(
          renderer!.root.findByProps({ 'aria-label': 'Dictation status' }).findByType('span')
            .children
        ).toEqual(['Stop dictation']);
      } finally {
        await act(async () => renderer?.unmount());
      }
    }
  );
});
