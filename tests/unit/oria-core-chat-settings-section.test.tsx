import { renderToStaticMarkup } from 'react-dom/server';
import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ChatSettingsSection } from '../../src/widgets/settings-shell/ui/ChatSettingsSection';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ChatSettingsSection', () => {
  it('renders a fail-closed unavailable state without the Hermes bridge', () => {
    vi.stubGlobal('window', { electronAPI: undefined });

    const html = renderToStaticMarkup(<ChatSettingsSection language="en" />);

    expect(html).toContain('Oria Core runtime is unavailable.');
  });

  it('renders a shared loading row before the chat configuration resolves', () => {
    vi.stubGlobal('window', { electronAPI: { oriaCore: {} } });

    const html = renderToStaticMarkup(<ChatSettingsSection language="en" />);

    expect(html).toContain('Chat');
    expect(html).toContain('Loading');
    expect(html).not.toContain('Save changes');
    expect(html).toContain('role="status"');
    expect(html).toContain('data-settings-card="default"');
  });

  it('uses one shared card and row stack for the chat draft fields', () => {
    vi.stubGlobal('window', { electronAPI: { oriaCore: {} } });

    const html = renderToStaticMarkup(<ChatSettingsSection language="en" />);

    expect(html.match(/data-settings-card="default"/g)).toHaveLength(1);
    expect(html).toContain('role="status"');
    expect(html).not.toContain('rounded-lg border border-border-subtle bg-control/40 p-3');
  });

  it('renders localized zh copy', () => {
    vi.stubGlobal('window', { electronAPI: { oriaCore: {} } });

    const html = renderToStaticMarkup(<ChatSettingsSection language="zh" />);

    expect(html).toContain('聊天');
    expect(html).toContain('个性');
    expect(html).not.toContain('保存更改');
    expect(html).toContain('加载中');
  });
});

type DataUrlReadMaxEnvelope = {
  ok: boolean;
  maxMb?: number;
  defaultMaxMb?: number;
  maxBytes?: number;
  code?: string;
  error?: string;
};

function dataUrlEnvelope(maxMb: number): DataUrlReadMaxEnvelope {
  return { ok: true, maxMb, defaultMaxMb: 16, maxBytes: maxMb * 1024 * 1024 };
}

function createDataUrlApi(storedMaxMb = 24) {
  return {
    get: vi.fn(async () => dataUrlEnvelope(storedMaxMb)),
    set: vi.fn(async (maxMb: number) => dataUrlEnvelope(maxMb)),
  };
}

const CHAT_VALUES = {
  personality: '',
  timezone: '',
  showReasoning: true,
  imageInputMode: 'auto' as const,
};

function stubWindowWithDataUrlApi(dataUrlApi: ReturnType<typeof createDataUrlApi>): void {
  vi.stubGlobal('window', {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    electronAPI: {
      oriaCore: {
        getChatConfig: vi.fn(async () => ({ values: CHAT_VALUES })),
        saveChatConfig: vi.fn(async ({ patch }) => ({ values: { ...CHAT_VALUES, ...patch } })),
      },
      filesystem: { dataUrlReadMax: dataUrlApi },
    },
  });
}

async function renderInteractive(onDirtyChange?: (dirty: boolean) => void): Promise<RenderedTree> {
  let renderer: RenderedTree | undefined;
  await act(async () => {
    renderer = create(<ChatSettingsSection language="en" onDirtyChange={onDirtyChange} />);
  });
  if (!renderer) throw new Error('renderer not created');
  return renderer;
}

async function settle() {
  await act(async () => undefined);
}

describe('General chat controls', () => {
  it('loads chat preferences without reading or exposing the internal attachment settings', async () => {
    const api = createDataUrlApi();
    stubWindowWithDataUrlApi(api);
    const renderer = await renderInteractive();
    expect(renderer.root.findAllByProps({ 'data-chat-field': 'attachmentSizeMaxMb' })).toHaveLength(
      0
    );
    expect(renderer.root.findAllByProps({ 'data-chat-field': 'imageInputMode' })).toHaveLength(0);
    expect(api.get).not.toHaveBeenCalled();
    expect(api.set).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });
});

describe('ChatSettingsSection draft lifecycle', () => {
  it('reports its patch-derived dirty state and clears it on unmount', async () => {
    const dataUrlApi = createDataUrlApi();
    const onDirtyChange = vi.fn();
    stubWindowWithDataUrlApi(dataUrlApi);

    const renderer = await renderInteractive(onDirtyChange);
    await settle();

    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    await act(async () => {
      renderer.root.findByProps({ 'data-chat-field': 'personality' }).props.onChange({
        target: { value: 'Concise and direct' },
      });
    });
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    expect(onDirtyChange.mock.calls.map(([dirty]) => dirty)).toEqual([false, true]);

    await act(async () => renderer.unmount());
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    expect(onDirtyChange.mock.calls.map(([dirty]) => dirty)).toEqual([false, true, false]);
  });

  it('clears a replaced callback before the new owner receives the current state', async () => {
    const dataUrlApi = createDataUrlApi();
    const firstOwner = vi.fn();
    const secondOwner = vi.fn();
    stubWindowWithDataUrlApi(dataUrlApi);

    const renderer = await renderInteractive(firstOwner);
    await settle();
    await act(async () => {
      renderer.root.findByProps({ 'data-chat-field': 'personality' }).props.onChange({
        target: { value: 'Concise and direct' },
      });
    });
    expect(firstOwner).toHaveBeenLastCalledWith(true);

    await act(async () => {
      renderer.update(<ChatSettingsSection language="en" onDirtyChange={secondOwner} />);
    });

    expect(firstOwner).toHaveBeenLastCalledWith(false);
    expect(firstOwner.mock.calls.map(([dirty]) => dirty)).toEqual([false, true, false]);
    expect(secondOwner).toHaveBeenLastCalledWith(true);
    expect(secondOwner.mock.calls.map(([dirty]) => dirty)).toEqual([true]);

    await act(async () => renderer.unmount());
    expect(secondOwner).toHaveBeenLastCalledWith(false);
    expect(secondOwner.mock.calls.map(([dirty]) => dirty)).toEqual([true, false]);
  });
});
