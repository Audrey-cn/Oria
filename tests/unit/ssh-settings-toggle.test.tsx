import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SshSettingsSection } from '../../src/features/ssh-connection/ui/SshSettingsSection';
import { i18n } from '../../src/widgets/settings-shell/model/i18n';

// Exercise an explicit SSH opt-out and the Settings toggle.
// When off, the TOFU explanation is shown and connection actions are hidden;
// when on, the existing SSH connection UI works. The toggle persists the
// user's choice through the settings store (store:settings:save) and the
// main-authoritative runtime flag (feature-flags:set), so it survives restarts.

const SSH_ENABLE_OFF_NOTE =
  'SSH 已关闭。首次连接新主机时，Oria 会先显示其指纹，经你确认信任后才会连接；已在 ~/.ssh/known_hosts 中的主机无需再次确认。';

const labels: Record<string, string> = { ...i18n.en, ...i18n.zh };

function createApi(overrides?: { initialEnabled?: boolean }) {
  // Stateful mock of the main-authoritative runtime flag: feature-flags:set
  // flips it and feature-flags:is-enabled reads the flipped value back.
  let runtimeEnabled = overrides?.initialEnabled === true;
  const api = {
    pickLocalPath: vi.fn<() => Promise<string | null>>(),
    isEnabled: vi.fn(async () => runtimeEnabled),
    set: vi.fn(async (_name: string, value: boolean) => {
      runtimeEnabled = value;
      return true;
    }),
    saveSettings: vi.fn(async (_settings: { enableSSH?: boolean }) => ({})),
    list: vi.fn(async () => ({ connections: [] })),
    onStatusChanged: vi.fn(() => () => {}),
    add: vi.fn(async () => ({ ok: true })),
    update: vi.fn(async () => ({ ok: true })),
    remove: vi.fn(async () => ({ ok: true })),
    connect: vi.fn(async () => ({ ok: true })),
    disconnect: vi.fn(async () => ({ ok: true })),
    test: vi.fn(async () => ({ ok: true })),
  };
  vi.stubGlobal('window', {
    electronAPI: {
      modelSettings: { pickLocalPath: api.pickLocalPath },
      featureFlags: { isEnabled: api.isEnabled, set: api.set },
      store: { saveSettings: api.saveSettings },
      ssh: {
        list: api.list,
        onStatusChanged: api.onStatusChanged,
        add: api.add,
        update: api.update,
        remove: api.remove,
        connect: api.connect,
        disconnect: api.disconnect,
        test: api.test,
      },
    },
  });
  return api;
}

async function renderSection(): Promise<RenderedTree> {
  let renderer: RenderedTree | undefined;
  await act(async () => {
    renderer = create(<SshSettingsSection t={labels} />);
  });
  await settle();
  if (!renderer) throw new Error('renderer not created');
  return renderer;
}

async function settle(): Promise<void> {
  await act(async () => undefined);
  await act(async () => undefined);
}

function markupText(renderer: RenderedTree): string {
  return JSON.stringify(renderer.toJSON());
}

function findCapabilityToggle(renderer: RenderedTree) {
  const switches = renderer.root.findAllByProps({ role: 'switch' });
  expect(switches).toHaveLength(1);
  return switches[0];
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('SSH settings capability toggle', () => {
  it('picks a private key only for key authentication and never submits on selection', async () => {
    const api = createApi({ initialEnabled: true });
    const renderer = await renderSection();
    const button = () =>
      renderer.root
        .findAllByType('button')
        .find((b) => b.props['data-settings-path-picker'] === 'ssh-private-key');
    await act(async () =>
      renderer.root.findByProps({ 'data-ssh-add-connection': true }).props.onClick()
    );
    expect(button()).toBeUndefined();
    const auth = renderer.root.findByType('select');
    await act(async () => auth.props.onChange({ target: { value: 'key' } }));
    const input = () => renderer.root.findByProps({ placeholder: labels.sshKeyPathPlaceholder });
    await act(async () => input().props.onChange({ currentTarget: { value: '~/.ssh/custom' } }));
    api.pickLocalPath
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('secret details'))
      .mockResolvedValueOnce('/home/test/工作 目录/id_ed25519');
    await act(async () => button()!.props.onClick());
    expect(api.pickLocalPath).toHaveBeenCalledWith('ssh-private-key');
    expect(input().props.value).toBe('~/.ssh/custom');
    await act(async () => button()!.props.onClick());
    expect(renderer.root.findAllByProps({ role: 'alert' })).toHaveLength(1);
    expect(markupText(renderer)).not.toContain('secret details');
    expect(input().props.value).toBe('~/.ssh/custom');
    await act(async () => button()!.props.onClick());
    expect(input().props.value).toBe('/home/test/工作 目录/id_ed25519');
    expect(renderer.root.findAllByProps({ role: 'alert' })).toHaveLength(0);
    expect(api.add).not.toHaveBeenCalled();
    expect(api.update).not.toHaveBeenCalled();
    expect(api.connect).not.toHaveBeenCalled();
    expect(api.test).not.toHaveBeenCalled();
    await act(async () => renderer.unmount());
  });

  it('discards a delayed pick after switching authentication methods', async () => {
    const api = createApi({ initialEnabled: true });
    const renderer = await renderSection();
    await act(async () =>
      renderer.root.findByProps({ 'data-ssh-add-connection': true }).props.onClick()
    );
    const auth = renderer.root.findByType('select');
    await act(async () => auth.props.onChange({ target: { value: 'key' } }));
    let resolve!: (path: string) => void;
    api.pickLocalPath.mockImplementationOnce(
      () =>
        new Promise<string>((done) => {
          resolve = done;
        })
    );
    const picker = renderer.root
      .findAllByType('button')
      .find((b) => b.props['data-settings-path-picker'] === 'ssh-private-key')!;
    await act(async () => {
      void picker.props.onClick();
    });
    expect(picker.props.disabled).toBe(true);
    await act(async () => auth.props.onChange({ target: { value: 'agent' } }));
    await act(async () => resolve('/discarded'));
    await act(async () => auth.props.onChange({ target: { value: 'key' } }));
    expect(
      renderer.root.findByProps({ placeholder: labels.sshKeyPathPlaceholder }).props.value
    ).toBe('');
    await act(async () => renderer.unmount());
  });

  it('shows the host-key trust explanation and hides connection actions while SSH is disabled', async () => {
    const api = createApi();
    const renderer = await renderSection();

    const markup = markupText(renderer);
    expect(markup).toContain(SSH_ENABLE_OFF_NOTE);
    expect(markup).not.toContain('data-ssh-add-connection');
    expect(markup).not.toContain('data-ssh-test-connection');

    const toggle = findCapabilityToggle(renderer);
    expect(toggle.props['aria-checked']).toBe(false);
    // Capability off → the gated ssh:list is never called.
    expect(api.list).not.toHaveBeenCalled();

    await act(async () => renderer.unmount());
  });

  it('toggling on calls featureFlags.set and persists the choice via the settings store', async () => {
    const api = createApi();
    const renderer = await renderSection();

    await act(async () => {
      findCapabilityToggle(renderer).props.onClick();
    });
    await settle();

    expect(api.set).toHaveBeenCalledWith('enableSSH', true);
    expect(api.saveSettings).toHaveBeenCalledWith({ enableSSH: true });

    const markup = markupText(renderer);
    expect(markup).not.toContain(SSH_ENABLE_OFF_NOTE);
    expect(markup).toContain('data-ssh-add-connection');
    // Once enabled, the existing connection UI loads the registry.
    expect(api.list).toHaveBeenCalled();

    await act(async () => renderer.unmount());
  });

  it('renders the existing UI when the capability is already on, and persists turning it off', async () => {
    const api = createApi({ initialEnabled: true });
    const renderer = await renderSection();

    let markup = markupText(renderer);
    expect(markup).not.toContain(SSH_ENABLE_OFF_NOTE);
    expect(markup).toContain('data-ssh-add-connection');
    expect(findCapabilityToggle(renderer).props['aria-checked']).toBe(true);
    expect(api.list).toHaveBeenCalled();

    await act(async () => {
      findCapabilityToggle(renderer).props.onClick();
    });
    await settle();

    expect(api.set).toHaveBeenCalledWith('enableSSH', false);
    expect(api.saveSettings).toHaveBeenCalledWith({ enableSSH: false });

    markup = markupText(renderer);
    expect(markup).toContain(SSH_ENABLE_OFF_NOTE);
    expect(markup).not.toContain('data-ssh-add-connection');

    await act(async () => renderer.unmount());
  });

  it('re-reads the flag and shows the error when persisting fails after the runtime set succeeded (toggle on)', async () => {
    const api = createApi();
    api.saveSettings.mockRejectedValue(new Error('settings store write failed'));
    const renderer = await renderSection();

    await act(async () => {
      findCapabilityToggle(renderer).props.onClick();
    });
    await settle();

    // feature-flags:set succeeded (session-scoped runtime flag flipped) ...
    expect(api.set).toHaveBeenCalledWith('enableSSH', true);
    expect(api.saveSettings).toHaveBeenCalledWith({ enableSSH: true });
    // ... but store:settings:save failed, so the UI re-reads the authoritative
    // flag (initial mount read + error-path re-read) ...
    expect(api.isEnabled).toHaveBeenCalledTimes(2);
    // ... reflects the re-read value and surfaces the persistence error.
    const markup = markupText(renderer);
    expect(markup).toContain('Could not save the SSH setting. Please retry.');
    expect(markup).not.toContain('settings store write failed');
    expect(findCapabilityToggle(renderer).props['aria-checked']).toBe(true);

    await act(async () => renderer.unmount());
  });

  it('still shows the error when persisting fails after the runtime set succeeded (toggle off)', async () => {
    const api = createApi({ initialEnabled: true });
    api.saveSettings.mockRejectedValue(new Error('settings store write failed'));
    const renderer = await renderSection();

    await act(async () => {
      findCapabilityToggle(renderer).props.onClick();
    });
    await settle();

    expect(api.set).toHaveBeenCalledWith('enableSSH', false);
    expect(api.saveSettings).toHaveBeenCalledWith({ enableSSH: false });
    // Re-read leaves the capability off — the error must not be hidden with it.
    expect(api.isEnabled).toHaveBeenCalledTimes(2);
    const markup = markupText(renderer);
    expect(markup).toContain('Could not save the SSH setting. Please retry.');
    expect(markup).not.toContain('settings store write failed');
    expect(markup).toContain(SSH_ENABLE_OFF_NOTE);
    expect(markup).not.toContain('data-ssh-add-connection');
    expect(findCapabilityToggle(renderer).props['aria-checked']).toBe(false);

    await act(async () => renderer.unmount());
  });
});
