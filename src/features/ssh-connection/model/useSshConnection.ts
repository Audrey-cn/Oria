import { tLang } from '../../../shared/i18n';
import { useAppStore } from '../../../stores/useAppStore';
import { useCallback, useEffect, useState } from 'react';
import { useConfirmStore } from '../../../shared/ui/GlobalConfirmDialog';
import type { SshConnection, SshFormState } from './types';

interface UseSshConnectionOptions {
  enabled: boolean;
  labels: Record<string, string>;
  loadWhileDisabled?: boolean;
}

const emptyForm: SshFormState = {
  id: '',
  name: '',
  host: '',
  port: '22',
  username: '',
  authMethod: 'password',
  keyPath: '',
  remoteDirectory: '',
};

export interface SshHostKeyInfo {
  host: string;
  port: number;
  hostKeyAlias?: string;
  keyType: string;
  fingerprint: string;
  keys: Array<{ keyType: string; fingerprint: string }>;
}

export type SshTestResult =
  | { ok: true; hostKeyWarning?: boolean }
  | { ok: false; errorClass: string; message: string; hostKey?: SshHostKeyInfo };

export function useSshConnection({
  enabled,
  labels: t,
  loadWhileDisabled = false,
}: UseSshConnectionOptions) {
  const language = useAppStore((s) => s.settings.language) ?? 'en';
  const tk = useCallback((key: string) => tLang(language, `settings.ssh.${key}`), [language]);
  const [connections, setConnections] = useState<SshConnection[]>([]);
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [form, setForm] = useState<SshFormState>(emptyForm);
  const [errorKey, setError] = useState('');
  const error = errorKey === 'noDesktop' ? t.sshNoDesktop : errorKey ? tk(errorKey) : '';
  const [isActioning, setIsActioning] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [testResult, setTestResult] = useState<SshTestResult | null>(null);
  // Fingerprint awaiting an explicit "trust": either from the form's test or a saved host.
  const [pendingHostKey, setPendingHostKey] = useState<{
    id: string | null;
    hostKey: SshHostKeyInfo;
  } | null>(null);
  const [isTrusting, setIsTrusting] = useState(false);
  const [trustFailed, setTrustFailed] = useState(false);

  const refresh = useCallback(async () => {
    const api = window.electronAPI?.ssh;
    if (!api?.list) {
      setError('noDesktop');
      setConnections([]);
      return;
    }

    try {
      const registry = await api.list();
      setConnections(registry.connections);
      setError('');
    } catch {
      setError('loadError');
      setConnections([]);
    }
  }, []);

  const shouldLoad = enabled || loadWhileDisabled;

  useEffect(() => {
    if (shouldLoad) {
      void refresh();
    }
  }, [shouldLoad, refresh]);

  useEffect(() => {
    if (!shouldLoad) return;
    const api = window.electronAPI?.ssh;
    if (!api?.onStatusChanged) return;

    const unsubscribe = api.onStatusChanged(() => {
      void refresh();
    });
    return unsubscribe;
  }, [shouldLoad, refresh]);

  const openForm = useCallback((conn?: SshConnection) => {
    setTestResult(null);
    if (!conn) {
      setForm(emptyForm);
    } else {
      setForm({
        id: conn.id,
        name: conn.name,
        host: conn.host,
        port: String(conn.port),
        username: conn.username,
        authMethod: conn.authMethod,
        keyPath: conn.keyPath ?? '',
        remoteDirectory: conn.remoteDirectory ?? '',
      });
    }
    setIsFormOpen(true);
  }, []);

  const save = useCallback(async () => {
    const api = window.electronAPI?.ssh;
    if (!api) {
      setError('noDesktop');
      return;
    }

    const port = Number(form.port);
    if (!form.name.trim() || !form.host.trim() || !form.username.trim()) {
      setError('required');
      return;
    }
    if (!Number.isFinite(port) || port <= 0 || port > 65535) {
      setError('portInvalid');
      return;
    }
    if (form.authMethod === 'key' && !form.keyPath.trim()) {
      setError('keyRequired');
      return;
    }

    const payload = {
      name: form.name.trim(),
      host: form.host.trim(),
      port,
      username: form.username.trim(),
      authMethod: form.authMethod,
      keyPath: form.authMethod === 'key' ? form.keyPath.trim() : undefined,
      remoteDirectory: form.remoteDirectory.trim(),
    };

    try {
      setIsActioning(true);
      const result = form.id
        ? await api.update({ id: form.id, ...payload })
        : await api.add(payload);
      if (typeof result === 'object' && result && 'ok' in result && result.ok === false) {
        setError('saveError');
        return;
      }
      setError('');
      setIsFormOpen(false);
      await refresh();
    } catch {
      setError('saveError');
    } finally {
      setIsActioning(false);
    }
  }, [form, refresh]);

  /** Probe the current form without persisting anything (form's "test connection"). */
  const testConnection = useCallback(async () => {
    const api = window.electronAPI?.ssh;
    if (!api?.test) {
      setError('noDesktop');
      return;
    }

    const port = Number(form.port);
    setTestResult(null);
    if (!form.host.trim() || !form.username.trim()) {
      setError('testRequired');
      return;
    }
    if (!Number.isFinite(port) || port <= 0 || port > 65535) {
      setError('portInvalid');
      return;
    }
    if (form.authMethod === 'key' && !form.keyPath.trim()) {
      setError('keyRequired');
      return;
    }

    try {
      setIsTesting(true);
      const result = await api.test({
        name: form.name.trim() || 'test',
        host: form.host.trim(),
        port,
        username: form.username.trim(),
        authMethod: form.authMethod,
        keyPath: form.authMethod === 'key' ? form.keyPath.trim() : undefined,
        remoteDirectory: form.remoteDirectory.trim(),
      });
      setTestResult(result);
      setTrustFailed(false);
      setPendingHostKey(
        !result.ok && result.errorClass === 'host-key-unknown' && result.hostKey
          ? { id: null, hostKey: result.hostKey }
          : null
      );
    } catch {
      setError('testError');
    } finally {
      setIsTesting(false);
    }
  }, [form]);

  /** Saved host stuck on an unconfirmed key: read its fingerprint so the user can decide. */
  const reviewHostKey = useCallback(async (conn: SshConnection) => {
    const api = window.electronAPI?.ssh;
    if (!api?.test) return;
    setTrustFailed(false);
    try {
      const result = await api.test({
        name: conn.name,
        host: conn.host,
        port: conn.port,
        username: conn.username,
        authMethod: conn.authMethod,
        keyPath: conn.authMethod === 'key' ? conn.keyPath : undefined,
        remoteDirectory: conn.remoteDirectory,
      });
      if (!result.ok && result.errorClass === 'host-key-unknown' && result.hostKey)
        setPendingHostKey({ id: conn.id, hostKey: result.hostKey });
      else setPendingHostKey(null);
    } catch {
      setPendingHostKey(null);
    }
  }, []);

  const dismissHostKey = useCallback(() => {
    setPendingHostKey(null);
    setTrustFailed(false);
  }, []);

  const remove = useCallback(
    async (id: string) => {
      const api = window.electronAPI?.ssh;
      if (!api?.remove) {
        setError('noDesktop');
        return;
      }
      if (!(await useConfirmStore.getState().showConfirm({ message: t.confirmDeleteSsh }))) {
        return;
      }

      try {
        setIsActioning(true);
        await api.remove(id);
        await refresh();
      } catch {
        setError('removeError');
      } finally {
        setIsActioning(false);
      }
    },
    [refresh, t.confirmDeleteSsh]
  );

  const connect = useCallback(
    async (id: string) => {
      const api = window.electronAPI?.ssh;
      if (!api?.connect) {
        setError('noDesktop');
        return;
      }

      try {
        setIsActioning(true);
        await api.connect(id);
        await refresh();
      } catch {
        setError('connectError');
      } finally {
        setIsActioning(false);
      }
    },
    [refresh]
  );

  const disconnect = useCallback(
    async (id: string) => {
      const api = window.electronAPI?.ssh;
      if (!api?.disconnect) {
        setError('noDesktop');
        return;
      }

      try {
        setIsActioning(true);
        await api.disconnect(id);
        await refresh();
      } catch {
        setError('disconnectError');
      } finally {
        setIsActioning(false);
      }
    },
    [refresh]
  );

  /** Write the confirmed fingerprint to the Oria known_hosts, then retry what was blocked. */
  const trustHostKey = useCallback(async () => {
    const api = window.electronAPI?.ssh;
    if (!pendingHostKey || !api?.trustHostKey) return;
    const { id, hostKey } = pendingHostKey;
    setIsTrusting(true);
    setTrustFailed(false);
    try {
      const outcome = await api.trustHostKey({
        host: hostKey.host,
        port: hostKey.port,
        hostKeyAlias: hostKey.hostKeyAlias,
        fingerprints: hostKey.keys.map((key) => key.fingerprint),
      });
      if (!outcome.ok) {
        setTrustFailed(true);
        return;
      }
      setPendingHostKey(null);
      if (id) {
        await api.connect?.(id);
        await refresh();
      } else {
        await testConnection();
      }
    } catch {
      setTrustFailed(true);
    } finally {
      setIsTrusting(false);
    }
  }, [pendingHostKey, refresh, testConnection]);

  return {
    pendingHostKey,
    isTrusting,
    trustFailed,
    trustHostKey,
    reviewHostKey,
    dismissHostKey,
    connections,
    error,
    isFormOpen,
    setIsFormOpen,
    form,
    setForm,
    isActioning,
    isTesting,
    testResult,
    setError,
    openForm,
    save,
    testConnection,
    remove,
    connect,
    disconnect,
  };
}
