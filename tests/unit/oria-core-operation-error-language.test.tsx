import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OriaRecoveryInstances } from '../../src/features/oria-engine-recovery';
import { OriaEngineRepair } from '../../src/modules/oria-shell/components/OriaEngineRepair';
import { OriaCoreImportSettings } from '../../src/modules/oria-shell/components/OriaCoreInitialization';
import { resetOriaCoreImportResultForTests } from '../../src/modules/oria-shell/model/oriaCoreImportResultStore';
import { SshSettingsSection } from '../../src/features/ssh-connection/ui/SshSettingsSection';
import { useSshConnection } from '../../src/features/ssh-connection/model/useSshConnection';
import { useAppStore } from '../../src/stores/useAppStore';
import { i18n } from '../../src/widgets/settings-shell/model/i18n';
import { tLang } from '../../src/shared/i18n';

const settings = useAppStore.getState().settings;
let renderer: RenderedTree;
beforeEach(() => resetOriaCoreImportResultForTests());
afterEach(() => {
  act(() => renderer?.unmount());
  useAppStore.setState({ settings });
});
const json = () => JSON.stringify(renderer.toJSON());
const button = (text: string) =>
  renderer.root.findAllByType('button').find((b) => b.children.join('').includes(text))!;
const setLanguage = (language: 'zh' | 'en') =>
  useAppStore.setState({ settings: { ...settings, language } });
async function assertSwitch(key: string) {
  expect(json()).toContain(tLang('zh', key));
  await act(async () => {
    setLanguage('en');
  });
  expect(json()).toContain(tLang('en', key));
  expect(json()).not.toContain(tLang('zh', key));
}

it('retranslates a recovery switch failure without remounting or reloading', async () => {
  setLanguage('zh');
  const status = vi.fn(async () => ({
    instances: [{ id: 'fixture', original: false, active: false }],
  }));
  Object.assign(window, {
    electronAPI: {
      oriaCoreInitialization: {
        status,
        initialize: vi.fn(async () => ({ ok: false, code: 'BUSY' })),
      },
    },
  });
  await act(async () => {
    renderer = create(<OriaRecoveryInstances />);
  });
  await act(async () => button('切换到恢复副本').props.onClick());
  await act(async () => button('确认切换并重启').props.onClick());
  await assertSwitch('settings.oriaCoreInit.error.BUSY');
  expect(status).toHaveBeenCalledTimes(1);
});

it('retranslates an import failure without remounting', async () => {
  setLanguage('zh');
  Object.assign(window, {
    electronAPI: {
      oriaCoreInitialization: {
        status: vi.fn(async () => ({ initialized: true, sourceAvailable: true, busy: false })),
        initialize: vi.fn(async () => ({ ok: false, code: 'BUSY' })),
      },
    },
  });
  await act(async () => {
    renderer = create(<OriaCoreImportSettings />);
  });
  await act(async () => button('导入已有 Oria Core 数据').props.onClick());
  await assertSwitch('settings.oriaCoreInit.error.BUSY');
});

it('retranslates an SSH persist failure while its banner stays open', async () => {
  setLanguage('zh');
  Object.assign(window, {
    electronAPI: {
      featureFlags: { isEnabled: vi.fn(async () => false), set: vi.fn(async () => true) },
      store: {
        saveSettings: vi.fn(async () => {
          throw new Error('fixture');
        }),
      },
    },
  });
  await act(async () => {
    renderer = create(<SshSettingsSection t={i18n.zh} />);
  });
  await act(async () => renderer.root.findByProps({ role: 'switch' }).props.onClick());
  await assertSwitch('settings.ssh.toggleError');
});

it('retranslates an SSH action failure without a refresh clearing it', async () => {
  setLanguage('zh');
  const list = vi.fn(async () => ({ connections: [] }));
  Object.assign(window, {
    electronAPI: {
      ssh: {
        list,
        connect: vi.fn(async () => {
          throw new Error('fixture');
        }),
      },
    },
  });
  function Harness() {
    const ssh = useSshConnection({ enabled: true, labels: i18n.zh });
    return (
      <>
        <button onClick={() => void ssh.connect('fixture')}>connect</button>
        <p role="alert">{ssh.error}</p>
      </>
    );
  }
  await act(async () => {
    renderer = create(<Harness />);
  });
  await act(async () => button('connect').props.onClick());
  await assertSwitch('settings.ssh.connectError');
  expect(list).toHaveBeenCalledTimes(1);
});

it.each([false, true])(
  'retranslates restore result (success=%s) and retains parameters',
  async (ok) => {
    setLanguage('zh');
    Object.assign(window, {
      electronAPI: {
        oriaCoreInitialization: {
          status: vi.fn(async () => ({
            backups: [{ id: 'fixture', createdAt: 1, schema: 32 }],
            recoveredName: 'fixture-copy',
          })),
          initialize: vi.fn(async () => ({ ok, code: ok ? undefined : 'BUSY' })),
        },
      },
    });
    await act(async () => {
      renderer = create(
        <OriaEngineRepair
          status={{
            state: 'crashed',
            version: 'fixture',
            commit: 'fixture',
            failure: { code: 'RECOVERY_REQUIRED', message: 'fixture' },
          }}
        />
      );
    });
    await act(async () => button('恢复').props.onClick());
    const key = ok ? 'settings.oriaCoreRepair.restored' : 'settings.oriaCoreInit.error.BUSY';
    const params = ok ? { name: 'fixture-copy' } : undefined;
    expect(json()).toContain(tLang('zh', key, params));
    await act(async () => {
      setLanguage('en');
    });
    expect(json()).toContain(tLang('en', key, params));
    expect(json()).not.toContain(tLang('zh', key, params));
  }
);

it('retranslates an initialization status failure without refetching', async () => {
  setLanguage('zh');
  const status = vi.fn(async () => {
    throw new Error('fixture');
  });
  Object.assign(window, { electronAPI: { oriaCoreInitialization: { status } } });
  await act(async () => {
    renderer = create(<OriaCoreImportSettings />);
  });
  await assertSwitch('settings.oriaCoreInit.statusError');
  expect(status).toHaveBeenCalledTimes(1);
});
