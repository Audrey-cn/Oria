import { act, create, type RenderedTree } from '../helpers/render-tree';
import { afterEach, expect, it, vi } from 'vitest';
import { SshConnectionSection } from '../../src/features/ssh-connection/ui/SshConnectionSection';
import { useAppStore } from '../../src/stores/useAppStore';
import { i18n } from '../../src/widgets/settings-shell/model/i18n';
import { tLang } from '../../src/shared/i18n';
import type { SshErrorClass } from '../../src/features/ssh-connection/model';

const originalSettings = useAppStore.getState().settings;
let renderer: RenderedTree | undefined;
afterEach(() => {
  act(() => renderer?.unmount());
  useAppStore.setState({ settings: originalSettings });
});

const cases = (
  ['unreachable', 'auth-failed', 'host-key-changed', 'timeout', 'unknown'] as SshErrorClass[]
).map((errorClass) => ({ errorClass, password: false }));
cases.push({ errorClass: 'auth-failed', password: true });

it.each(cases)(
  'translates $errorClass (password=$password) probe and persisted errors when the language changes',
  async ({ errorClass, password }) => {
    useAppStore.setState({ settings: { ...originalSettings, language: 'en' } });
    await act(async () => {
      renderer = create(
        <SshConnectionSection
          t={i18n.en}
          sshEnabled
          onToggleSsh={vi.fn()}
          error=""
          isFormOpen
          setIsFormOpen={vi.fn()}
          form={{
            id: '',
            name: 'fixture',
            host: 'example.com',
            port: '22',
            username: 'fixture',
            authMethod: password ? 'password' : 'key',
            keyPath: '/fixture/key',
          }}
          setForm={vi.fn()}
          isActioning={false}
          isTesting={false}
          testResult={{ ok: false, errorClass, message: '旧的中文诊断' }}
          connections={[
            {
              id: 'fixture',
              name: 'fixture',
              host: 'example.com',
              port: 22,
              username: 'fixture',
              authMethod: password ? 'password' : 'key',
              status: 'error',
              errorClass,
              errorMessage: '旧的中文诊断',
              createdAt: '2026-11-15T00:00:00Z',
              updatedAt: '2026-11-15T00:00:00Z',
            },
          ]}
          setError={vi.fn()}
          openForm={vi.fn()}
          save={vi.fn()}
          testConnection={vi.fn()}
          remove={vi.fn()}
          connect={vi.fn()}
          disconnect={vi.fn()}
        />
      );
    });
    const json = () => JSON.stringify(renderer!.toJSON());
    expect(json()).toContain(tLang('en', `settings.ssh.${password ? 'password' : errorClass}`));
    expect(json()).not.toMatch(/[\u3400-\u9fff]/);
    await act(async () => {
      useAppStore.setState({ settings: { ...originalSettings, language: 'zh' } });
    });
    expect(json()).toContain(tLang('zh', `settings.ssh.${password ? 'password' : errorClass}`));
    expect(json()).not.toContain('旧的中文诊断');
  }
);
