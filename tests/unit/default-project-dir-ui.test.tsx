import { act, create, type HostNode, type RenderedTree } from '../helpers/render-tree';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { WorkspaceSettingsSection } from '../../src/widgets/settings-shell/ui/WorkspaceSettingsSection';

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderedText(node: HostNode): string {
  return node.children
    .map((child) => (typeof child === 'string' ? child : renderedText(child)))
    .join('');
}

function findButton(root: HostNode, name: string): HostNode | undefined {
  return root.findAllByType('button').find((node) => renderedText(node) === name);
}

function buttonByName(root: HostNode, name: string): HostNode {
  const match = findButton(root, name);
  if (!match) throw new Error(`Missing button named ${name}`);
  return match;
}

// Backend-served shape for the config.yaml-backed workspace section, which
// must keep working next to the self-contained default-dir block.
function workspaceValues() {
  return {
    terminalCwd: '',
    repoScanEnabled: true,
    dockerImage: 'python:3.12-slim',
    sshHost: '',
    sshUser: '',
    sshPort: 22,
    sshKey: '',
    repoScanRoots: [],
    repoScanExcludePaths: [],
    codeExecutionMode: 'project',
    persistentShell: true,
    envPassthrough: [],
    fileReadMaxChars: 100_000,
  };
}

function oriaCoreStub() {
  return {
    getWorkspaceConfig: vi.fn(async () => ({ profile: null, values: workspaceValues() })),
    saveWorkspaceConfig: vi.fn(async () => ({ profile: null, values: workspaceValues() })),
  };
}

type SetResult = { ok: true; dir: string | null } | { ok: false; error: string };

interface DirBridgeOptions {
  dir?: string | null;
  defaultLabel?: string;
  set?: (dir: string | null) => Promise<SetResult>;
  pick?: () => Promise<{ canceled: boolean; dir: string | null }>;
}

function createModelSettingsStub(options: DirBridgeOptions = {}) {
  const getDefaultProjectDir = vi.fn(async () => ({
    dir: options.dir ?? null,
    defaultLabel: options.defaultLabel ?? '~/Dev',
    resolvedCwd: '/Users/dev/Dev',
  }));
  const setDefaultProjectDir = vi.fn(
    options.set ?? (async (dir: string | null): Promise<SetResult> => ({ ok: true, dir }))
  );
  const pickDefaultProjectDir = vi.fn(
    options.pick ?? (async () => ({ canceled: false, dir: '/x' }))
  );
  return { getDefaultProjectDir, setDefaultProjectDir, pickDefaultProjectDir };
}

type ModelSettingsStub = ReturnType<typeof createModelSettingsStub>;

function stubWindow(modelSettings?: ModelSettingsStub): void {
  vi.stubGlobal('window', {
    electronAPI: { oriaCore: oriaCoreStub(), ...(modelSettings ? { modelSettings } : {}) },
  });
}

async function renderSection(language: 'en' | 'zh' = 'en'): Promise<RenderedTree> {
  let renderer: RenderedTree | undefined;
  await act(async () => {
    renderer = create(<WorkspaceSettingsSection language={language} />);
  });
  if (!renderer) throw new Error('renderer not created');
  return renderer;
}

function dirBlock(renderer: RenderedTree): HostNode {
  return renderer.root.findByProps({ 'data-default-project-dir': 'block' });
}

function dirValue(renderer: RenderedTree): string {
  return renderedText(renderer.root.findByProps({ 'data-default-project-dir': 'value' }));
}

function dirDescription(renderer: RenderedTree): string {
  return renderedText(renderer.root.findByProps({ 'data-default-project-dir': 'description' }));
}

describe('Default project directory settings row (F16 bridge consumer)', () => {
  it('renders the stored directory with Change and Clear actions', async () => {
    stubWindow(createModelSettingsStub({ dir: '/tmp/proj', defaultLabel: '~/Dev' }));

    const renderer = await renderSection();
    const block = dirBlock(renderer);

    expect(dirValue(renderer)).toBe('/tmp/proj');
    expect(dirDescription(renderer)).toBe('/tmp/proj');
    expect(findButton(block, 'Change')).toBeDefined();
    expect(findButton(block, 'Clear')).toBeDefined();
    expect(findButton(block, 'Choose')).toBeUndefined();
  });

  it('renders Not set with the Defaults to fallback when no directory is stored', async () => {
    stubWindow(createModelSettingsStub({ dir: null, defaultLabel: '~/Dev' }));

    const renderer = await renderSection();
    const block = dirBlock(renderer);

    expect(dirValue(renderer)).toBe('Not set');
    expect(dirDescription(renderer)).toBe('Defaults to ~/Dev.');
    expect(findButton(block, 'Choose')).toBeDefined();
    expect(findButton(block, 'Clear')).toBeUndefined();
  });

  it('falls back to ~ when the default label is empty', async () => {
    stubWindow(createModelSettingsStub({ dir: null, defaultLabel: '' }));

    const renderer = await renderSection();

    expect(dirDescription(renderer)).toBe('Defaults to ~.');
  });

  it('renders nothing when the bridge trio is absent (fail-closed)', async () => {
    stubWindow(undefined);

    const renderer = await renderSection();

    expect(renderer.root.findAllByProps({ 'data-default-project-dir': 'block' })).toHaveLength(0);
    const text = renderedText(renderer.root);
    expect(text).toBe('');
  });

  it('renders nothing when the bridge trio is only partially present', async () => {
    const partial = createModelSettingsStub();
    vi.stubGlobal('window', {
      electronAPI: {
        oriaCore: oriaCoreStub(),
        modelSettings: { getDefaultProjectDir: partial.getDefaultProjectDir },
      },
    });

    const renderer = await renderSection();

    expect(renderer.root.findAllByProps({ 'data-default-project-dir': 'block' })).toHaveLength(0);
  });

  it('choose persists the picked directory and shows the success note', async () => {
    const modelSettings = createModelSettingsStub({
      dir: null,
      pick: async () => ({ canceled: false, dir: '/x' }),
    });
    stubWindow(modelSettings);

    const renderer = await renderSection();
    const block = dirBlock(renderer);

    await act(async () => {
      buttonByName(block, 'Choose').props.onClick();
    });

    expect(modelSettings.setDefaultProjectDir).toHaveBeenCalledWith('/x');
    expect(dirValue(renderer)).toBe('/x');
    expect(renderedText(dirBlock(renderer))).toContain(
      'Default project directory updated — start a new chat (Ctrl/⌘+N) for it to take effect'
    );
    expect(findButton(dirBlock(renderer), 'Clear')).toBeDefined();
  });

  it('choose does nothing when the picker is canceled', async () => {
    const modelSettings = createModelSettingsStub({
      dir: null,
      pick: async () => ({ canceled: true, dir: null }),
    });
    stubWindow(modelSettings);

    const renderer = await renderSection();

    await act(async () => {
      buttonByName(dirBlock(renderer), 'Choose').props.onClick();
    });

    expect(modelSettings.setDefaultProjectDir).not.toHaveBeenCalled();
    expect(dirValue(renderer)).toBe('Not set');
  });

  it('choose surfaces the ok-envelope error and keeps the previous value', async () => {
    const modelSettings = createModelSettingsStub({
      dir: '/tmp/proj',
      pick: async () => ({ canceled: false, dir: '/blocked' }),
      set: async () => ({ ok: false, error: 'Could not create directory: permission denied' }),
    });
    stubWindow(modelSettings);

    const renderer = await renderSection();

    await act(async () => {
      buttonByName(dirBlock(renderer), 'Change').props.onClick();
    });

    expect(modelSettings.setDefaultProjectDir).toHaveBeenCalledWith('/blocked');
    expect(dirValue(renderer)).toBe('/tmp/proj');
    expect(renderedText(dirBlock(renderer).findByProps({ role: 'alert' }))).toBe(
      'Could not create directory: permission denied'
    );
  });

  it('clear is only offered when a directory is set and resets the row to Not set', async () => {
    const modelSettings = createModelSettingsStub({ dir: '/tmp/proj', defaultLabel: '~/Dev' });
    stubWindow(modelSettings);

    const renderer = await renderSection();
    expect(findButton(dirBlock(renderer), 'Clear')).toBeDefined();

    await act(async () => {
      buttonByName(dirBlock(renderer), 'Clear').props.onClick();
    });

    expect(modelSettings.setDefaultProjectDir).toHaveBeenCalledWith(null);
    expect(dirValue(renderer)).toBe('Not set');
    expect(dirDescription(renderer)).toBe('Defaults to ~/Dev.');
    expect(findButton(dirBlock(renderer), 'Clear')).toBeUndefined();
    expect(findButton(dirBlock(renderer), 'Choose')).toBeDefined();
  });

  it('clear surfaces the ok-envelope failure and keeps the directory', async () => {
    const modelSettings = createModelSettingsStub({
      dir: '/tmp/proj',
      set: async () => ({ ok: false, error: 'Could not clear: disk on fire' }),
    });
    stubWindow(modelSettings);

    const renderer = await renderSection();

    await act(async () => {
      buttonByName(dirBlock(renderer), 'Clear').props.onClick();
    });

    expect(dirValue(renderer)).toBe('/tmp/proj');
    expect(renderedText(dirBlock(renderer).findByProps({ role: 'alert' }))).toBe(
      'Could not clear: disk on fire'
    );
  });

  it('disables both buttons while an operation is in flight', async () => {
    let resolvePick!: (value: { canceled: boolean; dir: string | null }) => void;
    const modelSettings = createModelSettingsStub({
      dir: '/tmp/proj',
      pick: () =>
        new Promise((resolve) => {
          resolvePick = resolve;
        }),
    });
    stubWindow(modelSettings);

    const renderer = await renderSection();

    await act(async () => {
      buttonByName(dirBlock(renderer), 'Change').props.onClick();
    });

    expect(buttonByName(dirBlock(renderer), 'Change').props.disabled).toBe(true);
    expect(buttonByName(dirBlock(renderer), 'Clear').props.disabled).toBe(true);

    await act(async () => {
      resolvePick({ canceled: true, dir: null });
    });

    expect(buttonByName(dirBlock(renderer), 'Change').props.disabled).toBe(false);
    expect(buttonByName(dirBlock(renderer), 'Clear').props.disabled).toBe(false);
  });

  it('renders localized zh copy', async () => {
    stubWindow(createModelSettingsStub({ dir: null, defaultLabel: '~/Dev' }));

    const renderer = await renderSection('zh');

    expect(renderedText(renderer.root)).toContain('默认项目目录');
    expect(dirValue(renderer)).toBe('未设置');
    expect(dirDescription(renderer)).toBe('默认使用 ~/Dev。');
  });
});
