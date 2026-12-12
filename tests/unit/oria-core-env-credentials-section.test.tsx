import { act, create, type HostNode, type RenderedTree } from '../helpers/render-tree';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useConfirmStore } from '../../src/shared/ui/GlobalConfirmDialog';
import { EnvCredentialsSection } from '../../src/widgets/settings-shell/ui/EnvCredentialsSection';

type InputNode = { focus: ReturnType<typeof vi.fn>; value: string };
const inputNodes = new WeakMap<RenderedTree, Map<string, InputNode>>();

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

function trackedSecret(value: string, onRead: () => void): { value: string } {
  const result = {} as { value: string };
  Object.defineProperty(result, 'value', {
    enumerable: true,
    get: () => {
      onRead();
      return value;
    },
  });
  return result;
}

const firstSecret = Array.from({ length: 17 }, (_, index) =>
  String.fromCharCode(65 + ((index * 7) % 26))
).join('');
const secondSecret = Array.from({ length: 19 }, (_, index) =>
  String.fromCharCode(97 + ((index * 5) % 26))
).join('');

function credentialInfo(
  description: string,
  overrides: Partial<PublicOriaCoreEnvVarInfo> = {}
): PublicOriaCoreEnvVarInfo {
  return {
    advanced: false,
    category: 'search',
    channelManaged: false,
    custom: false,
    description,
    isPassword: true,
    isSet: true,
    provider: '',
    providerLabel: '',
    redactedValue: '••••••••',
    tools: ['web_search'],
    url: null,
    ...overrides,
  };
}

function credentialVars() {
  return {
    FIXTURE_TOKEN: credentialInfo('Primary search credential'),
    SECOND_TOKEN: credentialInfo('Secondary model credential', {
      category: 'model',
      provider: 'fixture-model',
      tools: [],
    }),
    UNSET_TOKEN: credentialInfo('Optional browser credential', {
      isSet: false,
      redactedValue: null,
    }),
  };
}

function credentialApi(overrides: Record<string, unknown> = {}) {
  return {
    listEnvVars: vi.fn(async () => credentialVars()),
    setEnvVar: vi.fn(async () => ({ ok: true })),
    deleteEnvVar: vi.fn(async () => ({ ok: true })),
    revealEnvVar: vi.fn(async ({ key }: { key: string }) => ({
      value: key === 'FIXTURE_TOKEN' ? firstSecret : secondSecret,
    })),
    ...overrides,
  };
}

function renderedText(node: HostNode): string {
  return node.children
    .map((child) => (typeof child === 'string' ? child : renderedText(child)))
    .join('');
}

function accessibleText(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (!value || typeof value !== 'object') return '';
  if (Array.isArray(value)) return value.map(accessibleText).join('');
  const node = value as { children?: unknown[]; props?: Record<string, unknown> };
  if (node.props?.['aria-hidden'] === true || node.props?.['aria-hidden'] === 'true') return '';
  return [node.props?.['aria-label'], ...(node.children ?? [])].map(accessibleText).join('');
}

function buttonByName(node: HostNode, name: string): HostNode {
  const button = node
    .findAllByType('button')
    .find((candidate) => renderedText(candidate).trim() === name);
  if (!button) throw new Error(`Missing button named ${name}`);
  return button;
}

function credentialRow(renderer: RenderedTree, key: string): HostNode {
  const row = renderer.root
    .findAll((node) => node.type === 'div' && node.props['data-settings-row'] !== undefined)
    .find(
      (candidate) =>
        renderedText(candidate).includes(key) &&
        candidate.findAllByType('button').some((button) => renderedText(button).trim() === 'Edit')
    );
  if (!row) throw new Error(`Missing credential row ${key}`);
  return row;
}

function imperativeInput(renderer: RenderedTree, key: string): InputNode {
  const node = inputNodes.get(renderer)?.get(key);
  if (!node) throw new Error(`Missing imperative input ${key}`);
  return node;
}

async function renderCredentials(
  api = credentialApi(),
  onDirtyChange?: (dirty: boolean) => void
): Promise<RenderedTree> {
  vi.stubGlobal('window', {
    electronAPI: { oriaCore: api },
    requestAnimationFrame: vi.fn(() => 0),
    cancelAnimationFrame: vi.fn(),
  });
  let renderer!: RenderedTree;
  const nodes = new Map<string, InputNode>();
  await act(async () => {
    renderer = create(<EnvCredentialsSection language="en" onDirtyChange={onDirtyChange} />, {
      createRefValue: (element) => {
        if (element.type !== 'input') return {};
        const revealed = element.props['data-credential-revealed'];
        const key = revealed ? `revealed:${revealed}` : 'editor';
        const node = { focus: vi.fn(), value: '' } satisfies InputNode;
        nodes.set(key, node);
        return node;
      },
    });
    await Promise.resolve();
  });
  inputNodes.set(renderer, nodes);
  return renderer;
}

afterEach(() => {
  if (useConfirmStore.getState().state) useConfirmStore.getState().resolveConfirm(false);
  useConfirmStore.setState({ state: null });
  vi.unstubAllGlobals();
});

describe('EnvCredentialsSection', () => {
  it('pins every configured credential above closed, compact unset categories', async () => {
    const renderer = await renderCredentials();
    const card = renderer.root
      .findAllByProps({ 'data-settings-card': 'default' })
      .find((node) => node.findAllByProps({ 'data-configured-credentials': true }).length)!;
    expect(renderedText(card)).toContain('Configured credentials');
    expect(card.findAllByProps({ 'data-credential-row': 'FIXTURE_TOKEN' })).toHaveLength(1);
    expect(card.findAllByProps({ 'data-credential-row': 'SECOND_TOKEN' })).toHaveLength(1);
    expect(card.findAllByProps({ 'data-credential-row': 'UNSET_TOKEN' })).toHaveLength(0);
    expect(buttonByName(renderer.root, 'Configured (2)').props['aria-pressed']).toBe(false);
    const category = renderer.root.findByProps({ 'data-credential-category': 'search' });
    expect(category.props.open).toBe(false);
    const row = credentialRow(renderer, 'FIXTURE_TOKEN');
    expect(row.props.className).toContain('h-11');
    expect(buttonByName(row, 'Edit').props['aria-label']).toBe('Edit FIXTURE_TOKEN');
    expect(buttonByName(row, 'Reveal').props['aria-label']).toBe('Reveal FIXTURE_TOKEN');
    act(() => renderer.unmount());
  });

  it('filters configured, model, channel, and custom credentials and opens search matches', async () => {
    const renderer = await renderCredentials(
      credentialApi({
        listEnvVars: vi.fn(async () => ({
          ...credentialVars(),
          UNSET_MODEL: credentialInfo('Optional model', {
            isSet: false,
            category: 'provider',
            advanced: true,
          }),
          CHANNEL_TOKEN: credentialInfo('Channel credential', {
            isSet: false,
            category: 'messaging',
            channelManaged: true,
          }),
          CUSTOM_TOKEN: credentialInfo('My custom credential', {
            isSet: false,
            category: 'provider',
            custom: true,
          }),
        })),
      })
    );
    act(() => buttonByName(renderer.root, 'Configured (2)').props.onClick());
    expect(renderer.root.findAllByType('details')).toHaveLength(0);
    expect(renderer.root.findAllByProps({ 'data-credential-row': 'UNSET_TOKEN' })).toHaveLength(0);

    act(() => buttonByName(renderer.root, 'Models').props.onClick());
    expect(renderer.root.findAllByProps({ 'data-credential-row': 'SECOND_TOKEN' })).toHaveLength(1);
    expect(renderer.root.findByProps({ 'data-credential-category': 'models' }).props.open).toBe(
      true
    );
    expect(renderer.root.findAllByProps({ 'data-credential-row': 'FIXTURE_TOKEN' })).toHaveLength(
      0
    );
    act(() => buttonByName(renderer.root, 'Channels').props.onClick());
    expect(renderer.root.findByProps({ 'data-credential-category': 'channels' }).props.open).toBe(
      true
    );
    expect(renderer.root.findAllByProps({ 'data-credential-row': 'CHANNEL_TOKEN' })).toHaveLength(
      1
    );
    act(() => buttonByName(renderer.root, 'Custom').props.onClick());
    expect(renderer.root.findByProps({ 'data-credential-category': 'custom' }).props.open).toBe(
      true
    );
    expect(renderer.root.findAllByProps({ 'data-credential-row': 'CUSTOM_TOKEN' })).toHaveLength(1);

    act(() => buttonByName(renderer.root, 'Search').props.onClick());
    expect(renderer.root.findByProps({ 'data-credential-category': 'search' }).props.open).toBe(
      true
    );
    act(() => buttonByName(renderer.root, 'All').props.onClick());
    const search = renderer.root.findByProps({ type: 'search' });
    act(() => search.props.onChange({ target: { value: '  OPTIONAL BROWSER  ' } }));
    expect(renderer.root.findByProps({ 'data-credential-category': 'search' }).props.open).toBe(
      true
    );
    expect(renderer.root.findAllByProps({ 'data-credential-row': 'UNSET_TOKEN' })).toHaveLength(1);
    expect(renderer.root.findAllByProps({ 'data-credential-row': 'FIXTURE_TOKEN' })).toHaveLength(
      0
    );
    act(() => search.props.onChange({ target: { value: '' } }));
    expect(renderer.root.findByProps({ 'data-credential-category': 'search' }).props.open).toBe(
      false
    );
    act(() => search.props.onChange({ target: { value: 'no-such-key' } }));
    expect(renderedText(renderer.root)).toContain('No matching environment variables.');
    act(() => renderer.unmount());
  });

  it('invalidates deferred plaintext when a filter hides the row', async () => {
    const pending = deferred<{ value: string }>();
    const renderer = await renderCredentials(
      credentialApi({ revealEnvVar: vi.fn(() => pending.promise) })
    );
    let reads = 0;
    act(() => buttonByName(credentialRow(renderer, 'FIXTURE_TOKEN'), 'Reveal').props.onClick());
    act(() => buttonByName(renderer.root, 'Models').props.onClick());
    await act(async () => pending.resolve(trackedSecret(firstSecret, () => reads++)));
    expect(reads).toBe(0);
    expect(JSON.stringify(renderer.toJSON())).not.toContain(firstSecret);
    act(() => renderer.unmount());
  });

  it('offers known nonsecret channel choices without guessing the current value', async () => {
    const api = credentialApi({
      listEnvVars: vi.fn(async () => ({
        FEISHU_DOMAIN: credentialInfo('Region', {
          channelManaged: true,
          isPassword: false,
          category: 'messaging',
        }),
      })),
    });
    const renderer = await renderCredentials(api);
    act(() => buttonByName(credentialRow(renderer, 'FEISHU_DOMAIN'), 'Edit').props.onClick());
    const editor = renderer.root.findByProps({ 'data-credential-editor-input': true });
    expect(editor.type).toBe('select');
    expect(editor.props.defaultValue).toBe('');
    expect(editor.findAllByType('option').map((o) => o.props.value)).toEqual([
      '',
      'feishu',
      'lark',
    ]);
    expect(api.setEnvVar).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });

  it('keeps an unsuccessful save in the masked modal and clears its value on Escape', async () => {
    const api = credentialApi({ setEnvVar: vi.fn(async () => ({ ok: false })) });
    const onDirtyChange = vi.fn();
    const renderer = await renderCredentials(api, onDirtyChange);
    act(() => buttonByName(credentialRow(renderer, 'UNSET_TOKEN'), 'Edit').props.onClick());
    const editor = renderer.root.findByProps({ 'data-credential-editor-input': true });
    const node = imperativeInput(renderer, 'editor');
    act(() => {
      node.value = firstSecret;
      editor.props.onChange({ target: { value: firstSecret } });
    });
    await act(async () =>
      renderer.root.findByType('form').props.onSubmit({ preventDefault: vi.fn() })
    );
    const dialog = renderer.root.findByProps({ role: 'dialog' });
    expect(renderedText(dialog)).toContain('Save failed.');
    expect(editor.props.type).toBe('password');
    expect(node.value).toBe(firstSecret);
    expect(api.setEnvVar).toHaveBeenCalledTimes(1);
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    act(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(node.value).toBe('');
    expect(renderer.root.findAllByProps({ role: 'dialog' })).toHaveLength(0);
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    act(() => renderer.unmount());
  });

  it('explains its ownership and localizes known credential categories in Chinese', async () => {
    const api = credentialApi({
      listEnvVars: vi.fn(async () => ({
        SEARCH_API_KEY: credentialInfo('Search provider credential', {
          isSet: false,
          redactedValue: null,
        }),
      })),
    });
    vi.stubGlobal('window', { electronAPI: { oriaCore: api } });
    let renderer: RenderedTree | undefined;

    await act(async () => {
      renderer = create(<EnvCredentialsSection language="zh" />);
      await Promise.resolve();
    });
    const text = JSON.stringify(renderer!.toJSON());

    expect(text).toContain('凭据与环境变量');
    expect(text).toContain('不会修改系统全局环境变量');
    expect(text).toContain('搜索与浏览工具');
    expect(text).toContain('Search provider credential');
    expect(text.indexOf('SEARCH_API_KEY')).toBeLessThan(text.indexOf('Search provider credential'));
    expect(text).not.toContain('Tools & Keys');
    act(() => renderer?.unmount());
  });

  it('renders exactly one Refresh when the initial credential load fails', async () => {
    const renderer = await renderCredentials(
      credentialApi({
        listEnvVars: vi.fn(async () => {
          throw new Error('Initial credential failure');
        }),
      })
    );

    expect(renderer.root.findAllByProps({ role: 'alert' })).toHaveLength(1);
    expect(
      renderer.root
        .findAllByType('button')
        .filter((button) => renderedText(button).trim() === 'Refresh')
    ).toHaveLength(1);
    act(() => renderer.unmount());
  });

  it('discards a deferred Reveal response after refresh cleanup without reading plaintext', async () => {
    const pending = deferred<{ value: string }>();
    const revealEnvVar = vi.fn(() => pending.promise);
    const api = credentialApi({ revealEnvVar });
    const renderer = await renderCredentials(api);
    let plaintextReads = 0;

    act(() => buttonByName(credentialRow(renderer, 'FIXTURE_TOKEN'), 'Reveal').props.onClick());
    expect(revealEnvVar).toHaveBeenCalledTimes(1);
    await act(async () => {
      buttonByName(renderer.root, 'Refresh').props.onClick();
      await Promise.resolve();
    });
    expect(api.listEnvVars).toHaveBeenCalledTimes(2);

    await act(async () => {
      pending.resolve(trackedSecret(firstSecret, () => plaintextReads++));
      await Promise.resolve();
    });
    expect(plaintextReads).toBe(0);
    expect(
      renderer.root.findAllByProps({ 'data-credential-revealed': 'FIXTURE_TOKEN' })
    ).toHaveLength(0);
    expect(JSON.stringify(renderer.toJSON())).not.toContain(firstSecret);
    act(() => renderer.unmount());
  });

  it('discards a deferred Reveal response after delete initiation without reading plaintext', async () => {
    const pending = deferred<{ value: string }>();
    const revealEnvVar = vi.fn(() => pending.promise);
    const renderer = await renderCredentials(credentialApi({ revealEnvVar }));
    let plaintextReads = 0;

    act(() => buttonByName(credentialRow(renderer, 'FIXTURE_TOKEN'), 'Reveal').props.onClick());
    act(() => buttonByName(credentialRow(renderer, 'FIXTURE_TOKEN'), 'Delete').props.onClick());
    await act(async () => Promise.resolve());
    expect(useConfirmStore.getState().state).toMatchObject({ danger: true });

    await act(async () => {
      pending.resolve(trackedSecret(firstSecret, () => plaintextReads++));
      await Promise.resolve();
    });
    expect(plaintextReads).toBe(0);
    expect(
      renderer.root.findAllByProps({ 'data-credential-revealed': 'FIXTURE_TOKEN' })
    ).toHaveLength(0);
    await act(async () => useConfirmStore.getState().resolveConfirm(false));
    act(() => renderer.unmount());
  });

  it('does not read or commit a deferred Reveal response after unmount', async () => {
    const pending = deferred<{ value: string }>();
    const revealEnvVar = vi.fn(() => pending.promise);
    const renderer = await renderCredentials(credentialApi({ revealEnvVar }));
    let plaintextReads = 0;

    act(() => buttonByName(credentialRow(renderer, 'FIXTURE_TOKEN'), 'Reveal').props.onClick());
    expect(revealEnvVar).toHaveBeenCalledTimes(1);
    act(() => renderer.unmount());
    await act(async () => {
      pending.resolve(trackedSecret(firstSecret, () => plaintextReads++));
      await Promise.resolve();
    });

    expect(plaintextReads).toBe(0);
    expect(inputNodes.get(renderer)?.has('revealed:FIXTURE_TOKEN')).toBe(false);
  });

  it('keeps the newer row Reveal when an older deferred response arrives last', async () => {
    const older = deferred<{ value: string }>();
    const newer = deferred<{ value: string }>();
    const revealEnvVar = vi.fn(({ key }: { key: string }) =>
      key === 'FIXTURE_TOKEN' ? older.promise : newer.promise
    );
    const renderer = await renderCredentials(credentialApi({ revealEnvVar }));
    let olderPlaintextReads = 0;

    act(() => buttonByName(credentialRow(renderer, 'FIXTURE_TOKEN'), 'Reveal').props.onClick());
    act(() => buttonByName(credentialRow(renderer, 'SECOND_TOKEN'), 'Reveal').props.onClick());
    expect(revealEnvVar).toHaveBeenCalledTimes(2);

    await act(async () => {
      newer.resolve({ value: secondSecret });
      await Promise.resolve();
    });
    const newerSurface = imperativeInput(renderer, 'revealed:SECOND_TOKEN');
    expect(newerSurface.value).toBe(secondSecret);

    await act(async () => {
      older.resolve(trackedSecret(firstSecret, () => olderPlaintextReads++));
      await Promise.resolve();
    });
    expect(olderPlaintextReads).toBe(0);
    expect(newerSurface.value).toBe(secondSecret);
    expect(
      renderer.root.findAllByProps({ 'data-credential-revealed': 'FIXTURE_TOKEN' })
    ).toHaveLength(0);
    expect(
      renderer.root.findAllByProps({ 'data-credential-revealed': 'SECOND_TOKEN' })
    ).toHaveLength(1);
    act(() => renderer.unmount());
  });

  it('reveals visibly outside React data, hides, and switches with exact controller calls', async () => {
    const api = credentialApi();
    const renderer = await renderCredentials(api);

    await act(async () => {
      buttonByName(credentialRow(renderer, 'FIXTURE_TOKEN'), 'Reveal').props.onClick();
      await Promise.resolve();
    });
    const firstSurface = renderer.root.findByProps({
      'data-credential-revealed': 'FIXTURE_TOKEN',
    });
    const firstNode = imperativeInput(renderer, 'revealed:FIXTURE_TOKEN');
    expect(firstSurface.props).toMatchObject({
      'aria-hidden': true,
      readOnly: true,
      tabIndex: -1,
      type: 'text',
    });
    expect(firstSurface.props.className).not.toContain('sr-only');
    expect(firstNode.value).toBe(firstSecret);
    expect(JSON.stringify(renderer.toJSON())).not.toContain(firstSecret);
    expect(accessibleText(renderer.toJSON())).not.toContain(firstSecret);
    expect(api.revealEnvVar).toHaveBeenNthCalledWith(1, {
      profile: null,
      key: 'FIXTURE_TOKEN',
    });

    await act(async () => {
      buttonByName(credentialRow(renderer, 'FIXTURE_TOKEN'), 'Hide').props.onClick();
      await Promise.resolve();
    });
    expect(firstNode.value).toBe('');
    expect(
      renderer.root.findAllByProps({ 'data-credential-revealed': 'FIXTURE_TOKEN' })
    ).toHaveLength(0);
    expect(api.revealEnvVar).toHaveBeenCalledTimes(1);

    await act(async () => {
      buttonByName(credentialRow(renderer, 'FIXTURE_TOKEN'), 'Reveal').props.onClick();
      await Promise.resolve();
    });
    const switchedFrom = imperativeInput(renderer, 'revealed:FIXTURE_TOKEN');
    await act(async () => {
      buttonByName(credentialRow(renderer, 'SECOND_TOKEN'), 'Reveal').props.onClick();
      await Promise.resolve();
    });
    expect(switchedFrom.value).toBe('');
    expect(
      renderer.root.findAllByProps({ 'data-credential-revealed': 'FIXTURE_TOKEN' })
    ).toHaveLength(0);
    expect(imperativeInput(renderer, 'revealed:SECOND_TOKEN').value).toBe(secondSecret);
    expect(api.revealEnvVar).toHaveBeenCalledTimes(3);
    expect(api.revealEnvVar).toHaveBeenNthCalledWith(2, {
      profile: null,
      key: 'FIXTURE_TOKEN',
    });
    expect(api.revealEnvVar).toHaveBeenNthCalledWith(3, {
      profile: null,
      key: 'SECOND_TOKEN',
    });
    expect(JSON.stringify(renderer.toJSON())).not.toContain(secondSecret);
    expect(accessibleText(renderer.toJSON())).not.toContain(secondSecret);
    act(() => renderer.unmount());
  });

  it('uses shared destructive confirmation, names only the key, and executes delete once', async () => {
    const api = credentialApi();
    const renderer = await renderCredentials(api);

    await act(async () => {
      buttonByName(credentialRow(renderer, 'FIXTURE_TOKEN'), 'Reveal').props.onClick();
      await Promise.resolve();
    });
    const revealedNode = imperativeInput(renderer, 'revealed:FIXTURE_TOKEN');

    act(() => buttonByName(credentialRow(renderer, 'FIXTURE_TOKEN'), 'Delete').props.onClick());
    await act(async () => Promise.resolve());
    expect(revealedNode.value).toBe('');
    expect(useConfirmStore.getState().state).toMatchObject({ danger: true });
    expect(useConfirmStore.getState().state?.message).toContain('FIXTURE_TOKEN');
    expect(useConfirmStore.getState().state?.message).not.toContain(firstSecret);
    await act(async () => useConfirmStore.getState().resolveConfirm(false));
    expect(api.deleteEnvVar).not.toHaveBeenCalled();

    act(() => buttonByName(credentialRow(renderer, 'FIXTURE_TOKEN'), 'Delete').props.onClick());
    await act(async () => Promise.resolve());
    await act(async () => {
      useConfirmStore.getState().resolveConfirm(true);
      await Promise.resolve();
    });
    expect(api.deleteEnvVar).toHaveBeenCalledTimes(1);
    expect(api.deleteEnvVar).toHaveBeenCalledWith({ profile: null, key: 'FIXTURE_TOKEN' });
    expect(api.listEnvVars).toHaveBeenCalledTimes(2);
    act(() => renderer.unmount());
  });

  it('keeps exactly one imperative editor and clears it on switch, close, and successful save', async () => {
    const api = credentialApi();
    const onDirtyChange = vi.fn();
    const renderer = await renderCredentials(api, onDirtyChange);

    act(() => buttonByName(credentialRow(renderer, 'FIXTURE_TOKEN'), 'Edit').props.onClick());
    let editor = renderer.root.findByProps({ 'data-credential-editor-input': true });
    const firstEditorNode = imperativeInput(renderer, 'editor');
    act(() => {
      firstEditorNode.value = firstSecret;
      editor.props.onChange({ target: { value: firstSecret } });
    });
    expect(JSON.stringify(renderer.toJSON())).not.toContain(firstSecret);
    expect(renderer.root.findAllByProps({ role: 'dialog' })).toHaveLength(1);
    expect(editor.props.type).toBe('password');

    act(() => buttonByName(credentialRow(renderer, 'SECOND_TOKEN'), 'Edit').props.onClick());
    expect(firstEditorNode.value).toBe('');
    expect(renderer.root.findAllByProps({ 'data-credential-editor-input': true })).toHaveLength(1);
    expect(renderedText(renderer.root.findByProps({ role: 'dialog' }))).toContain('SECOND_TOKEN');
    editor = renderer.root.findByProps({ 'data-credential-editor-input': true });
    const secondEditorNode = imperativeInput(renderer, 'editor');
    act(() => {
      secondEditorNode.value = secondSecret;
      editor.props.onChange({ target: { value: secondSecret } });
    });
    act(() => buttonByName(renderer.root, 'Cancel').props.onClick());
    expect(secondEditorNode.value).toBe('');
    expect(renderer.root.findAllByProps({ 'data-credential-editor-input': true })).toHaveLength(0);

    act(() => buttonByName(credentialRow(renderer, 'FIXTURE_TOKEN'), 'Edit').props.onClick());
    editor = renderer.root.findByProps({ 'data-credential-editor-input': true });
    const savedEditorNode = imperativeInput(renderer, 'editor');
    act(() => {
      savedEditorNode.value = firstSecret;
      editor.props.onChange({ target: { value: firstSecret } });
    });
    await act(async () => {
      renderer.root.findByType('form').props.onSubmit({ preventDefault: vi.fn() });
      await Promise.resolve();
    });
    expect(api.setEnvVar).toHaveBeenCalledTimes(1);
    expect(api.setEnvVar).toHaveBeenCalledWith({
      profile: null,
      key: 'FIXTURE_TOKEN',
      value: firstSecret,
    });
    expect(api.listEnvVars).toHaveBeenCalledTimes(2);
    expect(savedEditorNode.value).toBe('');
    expect(renderer.root.findAllByProps({ 'data-credential-editor-input': true })).toHaveLength(0);
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    act(() => renderer.unmount());
  });

  it('retains ready rows and editor on refresh rejection, then clears errors and secrets on recovery', async () => {
    const listEnvVars = vi
      .fn()
      .mockResolvedValueOnce(credentialVars())
      .mockRejectedValueOnce(new Error('Fixture refresh failed'))
      .mockResolvedValueOnce(credentialVars());
    const revealEnvVar = vi
      .fn()
      .mockRejectedValueOnce(new Error('Fixture reveal failed'))
      .mockResolvedValueOnce({ value: secondSecret });
    const api = credentialApi({ listEnvVars, revealEnvVar });
    const renderer = await renderCredentials(api);

    act(() => buttonByName(credentialRow(renderer, 'FIXTURE_TOKEN'), 'Edit').props.onClick());
    const editor = renderer.root.findByProps({ 'data-credential-editor-input': true });
    const editorNode = imperativeInput(renderer, 'editor');
    act(() => {
      editorNode.value = firstSecret;
      editor.props.onChange({ target: { value: firstSecret } });
    });
    await act(async () => {
      buttonByName(credentialRow(renderer, 'SECOND_TOKEN'), 'Reveal').props.onClick();
      await Promise.resolve();
    });
    expect(renderedText(renderer.root.findByProps({ role: 'alert' }))).toContain('Reveal failed.');

    await act(async () => {
      buttonByName(renderer.root, 'Refresh').props.onClick();
      await Promise.resolve();
    });
    expect(listEnvVars).toHaveBeenCalledTimes(2);
    expect(credentialRow(renderer, 'FIXTURE_TOKEN')).toBeTruthy();
    expect(renderer.root.findByProps({ 'data-credential-editor-input': true })).toBeTruthy();
    expect(editorNode.value).toBe(firstSecret);
    expect(renderer.root.findAllByProps({ role: 'alert' })).toHaveLength(1);
    expect(renderedText(renderer.root.findByProps({ role: 'alert' }))).toContain(
      'Fixture refresh failed'
    );
    expect(renderedText(renderer.root.findByProps({ role: 'alert' }))).not.toContain(
      'Reveal failed.'
    );

    await act(async () => {
      buttonByName(credentialRow(renderer, 'SECOND_TOKEN'), 'Reveal').props.onClick();
      await Promise.resolve();
    });
    const revealedNode = imperativeInput(renderer, 'revealed:SECOND_TOKEN');
    expect(revealedNode.value).toBe(secondSecret);

    await act(async () => {
      buttonByName(renderer.root, 'Refresh').props.onClick();
      await Promise.resolve();
    });
    expect(listEnvVars).toHaveBeenCalledTimes(3);
    expect(credentialRow(renderer, 'FIXTURE_TOKEN')).toBeTruthy();
    expect(renderer.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
    expect(renderer.root.findAllByProps({ 'data-credential-editor-input': true })).toHaveLength(0);
    expect(
      renderer.root.findAllByProps({ 'data-credential-revealed': 'SECOND_TOKEN' })
    ).toHaveLength(0);
    expect(editorNode.value).toBe('');
    expect(revealedNode.value).toBe('');
    act(() => renderer.unmount());
  });
});
