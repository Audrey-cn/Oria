import { SettingsPathPicker } from '../../../shared/ui/SettingsPathPicker';
import { tLang } from '../../../shared/i18n';
import { useAppStore } from '../../../stores/useAppStore';
import {
  useEffect,
  useId,
  useState,
  type Dispatch,
  type SetStateAction,
  type ReactNode,
} from 'react';
import { Plug, Terminal, Trash2, Pencil, Unplug, Network } from 'lucide-react';
import { Select, SettingsCard, SettingsSection, Toggle } from '../../../shared/ui';
import { SshHostKeyPrompt, type SshHostKeyPromptInfo } from '../../../shared/ui/SshHostKeyPrompt';
import type { SshConnection, SshErrorClass, SshFormState } from '../model';
import { SshLatencyBadge, type SshReconnectPhase } from './SshLatencyBadge';

function LiveSshLatencyPill({
  id,
  status,
  language,
}: {
  id: string;
  status: SshConnection['status'];
  language: 'zh' | 'en';
}) {
  const [health, setHealth] = useState<{ rttMs: number | null; status: SshReconnectPhase } | null>(
    null
  );
  useEffect(() => {
    if (status !== 'connected') {
      setHealth(null);
      return;
    }
    const probe = window.electronAPI?.ssh?.getHealthStatus;
    if (!probe) return;
    let cancelled = false;
    void probe(id)
      .then((res) => {
        if (!cancelled && res) setHealth({ rttMs: res.rttMs, status: res.status });
      })
      .catch(() => {
        /* best-effort latency display */
      });
    return () => {
      cancelled = true;
    };
  }, [id, status]);

  if (status !== 'connected' || !health) return null;
  return <SshLatencyBadge rttMs={health.rttMs} phase={health.status} language={language} />;
}

interface SshConnectionSectionProps {
  t: Record<string, string>;
  /** SSH capability state from the main-authoritative `enableSSH` flag. */
  sshEnabled: boolean;
  onToggleSsh: (enabled: boolean) => void;
  isTogglingSsh?: boolean;
  connections: SshConnection[];
  renderHostFooter?: (host: SshConnection) => ReactNode;
  error: string;
  isFormOpen: boolean;
  setIsFormOpen: Dispatch<SetStateAction<boolean>>;
  form: SshFormState;
  setForm: Dispatch<SetStateAction<SshFormState>>;
  isActioning: boolean;
  isTesting: boolean;
  testResult:
    | { ok: true; hostKeyWarning?: boolean }
    | { ok: false; errorClass: string; message: string }
    | null;
  /** Fingerprint waiting for an explicit trust decision (form test when `id` is null). */
  pendingHostKey?: { id: string | null; hostKey: SshHostKeyPromptInfo } | null;
  isTrusting?: boolean;
  trustFailed?: boolean;
  trustHostKey?: () => Promise<void>;
  reviewHostKey?: (conn: SshConnection) => Promise<void>;
  dismissHostKey?: () => void;
  setError: Dispatch<SetStateAction<string>>;
  openForm: (conn?: SshConnection) => void;
  save: () => Promise<void>;
  testConnection: () => Promise<void>;
  remove: (id: string) => Promise<void>;
  connect: (id: string) => Promise<void>;
  disconnect: (id: string) => Promise<void>;
}

const ERROR_CLASS_LABEL_KEYS: Record<SshErrorClass, string> = {
  unreachable: 'sshErrorUnreachable',
  'auth-failed': 'sshErrorAuthFailed',
  'host-key-unknown': 'sshErrorHostKeyUnknown',
  'host-key-changed': 'sshErrorHostKeyChanged',
  timeout: 'sshErrorTimeout',
  'workspace-unavailable': 'sshErrorWorkspaceUnavailable',
  unknown: 'sshErrorUnknown',
};

function statusBadge(status: SshConnection['status'], t: Record<string, string>) {
  const map: Record<string, { label: string; cls: string }> = {
    connected: {
      label: t.sshConnected,
      cls: 'border-success/30 bg-success/10 text-success',
    },
    connecting: {
      label: t.sshConnecting,
      cls: 'border-warning/30 bg-warning/10 text-warning',
    },
    error: {
      label: t.sshError,
      cls: 'border-danger/30 bg-danger/10 text-danger',
    },
    disconnected: {
      label: t.sshDisconnected,
      cls: 'border-border-subtle bg-control text-text-500',
    },
  };
  const entry = map[status] ?? map.disconnected;
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-medium ${entry.cls}`}
    >
      {entry.label}
    </span>
  );
}

function SshWorkspaceListing({ id, t }: { id: string; t: Record<string, string> }) {
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [listing, setListing] = useState<{
    directory: string;
    entries: string[];
    truncated: boolean;
  }>();

  const [preview, setPreview] = useState<{ name: string; text: string }>();
  const [previewFailed, setPreviewFailed] = useState(false);
  const [draft, setDraft] = useState<{ name: string; text: string; original?: string }>();
  const [createFailed, setCreateFailed] = useState(false);

  const [command, setCommand] = useState<string>();
  const [commandFailed, setCommandFailed] = useState(false);
  const [commandResult, setCommandResult] = useState<{
    output: string;
    exitCode: number;
    outcome: 'exited' | 'timeout' | 'output-limit';
  }>();

  const run = async () => {
    const api = window.electronAPI?.ssh;
    if (!api?.runWorkspaceCommand || !command?.trim()) return;
    setLoading(true);
    setCommandFailed(false);
    setCommandResult(undefined);
    try {
      setCommandResult(await api.runWorkspaceCommand(id, command));
    } catch {
      setCommandFailed(true);
    } finally {
      setLoading(false);
    }
  };

  const open = async (name: string) => {
    const api = window.electronAPI?.ssh;
    if (!api?.readWorkspaceText) return;
    setLoading(true);
    setPreview(undefined);
    setPreviewFailed(false);
    try {
      setPreview({ name, text: await api.readWorkspaceText(id, name) });
    } catch {
      setPreviewFailed(true);
    } finally {
      setLoading(false);
    }
  };

  const load = async () => {
    const api = window.electronAPI?.ssh;
    if (!api?.listWorkspace) return;
    setLoading(true);
    setFailed(false);
    setPreview(undefined);
    setPreviewFailed(false);
    try {
      setListing(await api.listWorkspace(id));
    } catch {
      setListing(undefined);
      setFailed(true);
    } finally {
      setLoading(false);
    }
  };

  const create = async () => {
    const api = window.electronAPI?.ssh;
    if (!api?.createWorkspaceText || !draft?.name) return;
    setLoading(true);
    setCreateFailed(false);
    try {
      if (draft.original !== undefined) {
        await api.updateWorkspaceText(id, draft.name, draft.original, draft.text);
        setPreview({ name: draft.name, text: draft.text });
        setDraft(undefined);
      } else {
        await api.createWorkspaceText(id, draft.name, draft.text);
        setDraft(undefined);
        await load();
      }
    } catch {
      setCreateFailed(true);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="mt-3 border-t border-border pt-3 text-xs text-text-400">
      <button
        type="button"
        onClick={() => void load()}
        disabled={loading}
        className="rounded-md border border-border px-2 py-1 hover:bg-control-hover disabled:opacity-50"
      >
        {loading ? t.sshWorkspaceLoading : t.sshListWorkspace}
      </button>
      {!draft && (
        <button
          type="button"
          onClick={() => {
            setCreateFailed(false);
            setDraft({ name: '', text: '' });
          }}
          disabled={loading}
          className="ml-2 rounded-md border border-border px-2 py-1 hover:bg-control-hover"
        >
          {t.sshWorkspaceCreate}
        </button>
      )}
      {draft && (
        <form
          className="mt-2 space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void create();
          }}
        >
          <input
            aria-label={t.sshWorkspaceFileName}
            placeholder={t.sshWorkspaceFileName}
            value={draft.name}
            onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            readOnly={draft.original !== undefined}
            maxLength={255}
            className="w-full rounded-md border border-border bg-panel p-2"
          />
          <textarea
            aria-label={t.sshWorkspaceFileText}
            value={draft.text}
            onChange={(event) => setDraft({ ...draft, text: event.target.value })}
            maxLength={65536}
            className="min-h-20 w-full rounded-md border border-border bg-panel p-2"
          />
          <button
            type="submit"
            disabled={loading || !draft.name}
            className="rounded-md border border-border px-2 py-1 disabled:opacity-50"
          >
            {draft.original === undefined ? t.sshWorkspaceCreate : t.sshWorkspaceSave}
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => setDraft(undefined)}
            className="ml-2 rounded-md border border-border px-2 py-1"
          >
            {t.sshCancel}
          </button>
          {createFailed && (
            <p role="alert" className="text-danger">
              {draft.original === undefined ? t.sshWorkspaceCreateError : t.sshWorkspaceUpdateError}
            </p>
          )}
        </form>
      )}
      {command === undefined ? (
        <button
          type="button"
          onClick={() => setCommand('')}
          disabled={loading}
          className="ml-2 rounded-md border border-border px-2 py-1 hover:bg-control-hover disabled:opacity-50"
        >
          {t.sshWorkspaceRun}
        </button>
      ) : (
        <form
          className="mt-2 space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void run();
          }}
        >
          <textarea
            aria-label={t.sshWorkspaceCommand}
            value={command}
            onChange={(event) => setCommand(event.target.value)}
            maxLength={4096}
            disabled={loading}
            className="min-h-16 w-full rounded-md border border-border bg-panel p-2"
          />
          <p>{t.sshWorkspaceCommandLimits}</p>
          <button
            type="submit"
            disabled={loading || !command.trim()}
            className="rounded-md border border-border px-2 py-1 disabled:opacity-50"
          >
            {t.sshWorkspaceRun}
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => {
              setCommand(undefined);
              setCommandResult(undefined);
              setCommandFailed(false);
            }}
            className="ml-2 rounded-md border border-border px-2 py-1"
          >
            {t.sshCancel}
          </button>
          {commandFailed && (
            <p role="alert" className="text-danger">
              {t.sshWorkspaceCommandError}
            </p>
          )}
          {commandResult && (
            <div data-ssh-command-result>
              <p>
                {commandResult.outcome === 'timeout'
                  ? t.sshWorkspaceCommandTimeout
                  : commandResult.outcome === 'output-limit'
                    ? t.sshWorkspaceCommandOutputLimit
                    : `${t.sshWorkspaceCommandExit} ${commandResult.exitCode}`}
              </p>
              <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md bg-control p-2">
                {commandResult.output}
              </pre>
            </div>
          )}
        </form>
      )}
      {failed && (
        <p role="alert" className="mt-2 text-danger">
          {t.sshWorkspaceListError}
        </p>
      )}
      {listing && (
        <div className="mt-2 space-y-1">
          <p className="break-all text-text-300">{listing.directory}</p>
          {listing.entries.length ? (
            <ul className="max-h-48 space-y-1 overflow-auto" aria-label={t.sshListWorkspace}>
              {listing.entries.map((entry, index) => (
                <li key={index}>
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => void open(entry)}
                    className="whitespace-pre-wrap break-all text-left hover:underline disabled:opacity-50"
                  >
                    {entry}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p>{t.sshWorkspaceEmpty}</p>
          )}
          {listing.truncated && <p>{t.sshWorkspaceTruncated}</p>}
        </div>
      )}
      {previewFailed && (
        <p role="alert" className="mt-2 text-danger">
          {t.sshWorkspacePreviewError}
        </p>
      )}
      {preview && (
        <div className="mt-2 space-y-1">
          <p className="break-all text-text-300">{preview.name}</p>
          {!draft && (
            <button
              type="button"
              disabled={loading}
              onClick={() => {
                setCreateFailed(false);
                setDraft({ ...preview, original: preview.text });
              }}
              className="rounded-md border border-border px-2 py-1 hover:bg-control-hover"
            >
              {t.sshWorkspaceEdit}
            </button>
          )}
          <pre
            data-ssh-workspace-preview
            className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md bg-control p-2"
          >
            {preview.text}
          </pre>
        </div>
      )}
    </div>
  );
}

export function SshConnectionSection({
  t,
  sshEnabled,
  onToggleSsh,
  isTogglingSsh = false,
  connections,
  renderHostFooter,
  error,
  isFormOpen,
  setIsFormOpen,
  form,
  setForm,
  isActioning,
  isTesting,
  testResult,
  pendingHostKey = null,
  isTrusting = false,
  trustFailed = false,
  trustHostKey,
  reviewHostKey,
  dismissHostKey,
  setError,
  openForm,
  save,
  testConnection,
  remove,
  connect,
  disconnect,
}: SshConnectionSectionProps) {
  const keyPathId = useId();
  const language = useAppStore((s) => s.settings.language) ?? 'en';
  // Probe messages remain backward compatible diagnostics in main. UI copy is
  // translated by the stable classification, including persisted legacy results.
  const probeMessage = (errorClass: string | undefined, password: boolean) =>
    tLang(
      language,
      `settings.ssh.${
        password && errorClass === 'auth-failed'
          ? 'password'
          : errorClass && errorClass in ERROR_CLASS_LABEL_KEYS
            ? errorClass
            : 'unknown'
      }`
    );
  return (
    <div className="flex flex-col gap-[var(--settings-section-gap)]">
      <SettingsCard data-ssh-capability className="p-4">
        <SettingsSection
          title={t.sshEnableTitle}
          subtitle={
            !sshEnabled ? <span data-ssh-disabled-note>{t.sshEnableOffNote}</span> : undefined
          }
          actions={
            <Toggle
              checked={sshEnabled}
              disabled={isTogglingSsh}
              onChange={(next) => onToggleSsh(next)}
              aria-label={t.sshEnableTitle}
            />
          }
        />
      </SettingsCard>

      {sshEnabled && (
        <SettingsSection
          title={t.sshConnections}
          subtitle={t.sshConnectionsDesc}
          actions={
            <button
              type="button"
              data-ssh-add-connection
              onClick={() => {
                openForm();
                setError('');
              }}
              className="h-8 rounded-md bg-accent px-3 text-xs text-accent-fg hover:bg-accent-hover"
            >
              {t.sshAddConnection}
            </button>
          }
        >
          {error && (
            <div className="rounded-md border border-warning/25 bg-warning/10 px-3 py-2 text-xs leading-5 text-warning">
              {error}
            </div>
          )}

          {isFormOpen && (
            <SettingsCard className="bg-control p-4">
              <div className="grid gap-3">
                <label className="space-y-1.5 text-xs text-text-400">
                  <span>{t.sshName}</span>
                  <input
                    value={form.name}
                    onChange={(event) =>
                      setForm((current) => ({ ...current, name: event.target.value }))
                    }
                    className="h-9 w-full rounded-md border border-border bg-panel px-3 text-sm text-text-100 outline-none focus:ring-1 focus:ring-accent/15"
                  />
                </label>
                <div className="grid grid-cols-3 gap-3">
                  <label className="col-span-2 space-y-1.5 text-xs text-text-400">
                    <span>{t.sshHost}</span>
                    <input
                      value={form.host}
                      onChange={(event) =>
                        setForm((current) => ({ ...current, host: event.target.value }))
                      }
                      className="h-9 w-full rounded-md border border-border bg-panel px-3 text-sm text-text-100 outline-none focus:ring-1 focus:ring-accent/15"
                      placeholder="192.168.1.100"
                    />
                  </label>
                  <label className="space-y-1.5 text-xs text-text-400">
                    <span>{t.sshPort}</span>
                    <input
                      value={form.port}
                      onChange={(event) =>
                        setForm((current) => ({ ...current, port: event.target.value }))
                      }
                      className="h-9 w-full rounded-md border border-border bg-panel px-3 text-sm text-text-100 outline-none focus:ring-1 focus:ring-accent/15"
                      placeholder="22"
                    />
                  </label>
                </div>
                <label className="space-y-1.5 text-xs text-text-400">
                  <span>{t.sshUsername}</span>
                  <input
                    value={form.username}
                    onChange={(event) =>
                      setForm((current) => ({ ...current, username: event.target.value }))
                    }
                    className="h-9 w-full rounded-md border border-border bg-panel px-3 text-sm text-text-100 outline-none focus:ring-1 focus:ring-accent/15"
                  />
                </label>
                <label className="space-y-1.5 text-xs text-text-400">
                  <span>{t.sshAuthMethod}</span>
                  <Select
                    options={[
                      { value: 'password', label: t.sshAuthPassword },
                      { value: 'key', label: t.sshAuthKey },
                      { value: 'agent', label: t.sshAuthAgent },
                    ]}
                    value={form.authMethod}
                    onChange={(value) =>
                      setForm((current) => ({
                        ...current,
                        authMethod: value as SshFormState['authMethod'],
                      }))
                    }
                  />
                </label>
                <label className="space-y-1.5 text-xs text-text-400">
                  <span>{t.sshRemoteDirectory}</span>
                  <input
                    value={form.remoteDirectory}
                    onChange={(event) =>
                      setForm((current) => ({ ...current, remoteDirectory: event.target.value }))
                    }
                    className="h-9 w-full rounded-md border border-border bg-panel px-3 text-sm text-text-100 outline-none focus:ring-1 focus:ring-accent/15"
                    placeholder="/srv/project"
                  />
                </label>
                {form.authMethod === 'key' && (
                  <div className="min-w-0 space-y-1.5 text-xs text-text-400">
                    <label htmlFor={keyPathId}>{t.sshKeyPath}</label>
                    <div className="flex items-center gap-2">
                      <input
                        id={keyPathId}
                        value={form.keyPath}
                        onChange={(event) => {
                          const keyPath = event.currentTarget.value;
                          setForm((current) => ({ ...current, keyPath }));
                        }}
                        className="h-9 min-w-0 flex-1 rounded-md border border-border bg-panel px-3 text-sm text-text-100 outline-none focus:ring-1 focus:ring-accent/15"
                        placeholder={t.sshKeyPathPlaceholder}
                      />
                      <SettingsPathPicker
                        key={form.id}
                        purpose="ssh-private-key"
                        value={form.keyPath}
                        disabled={isTesting || isActioning}
                        onPick={(keyPath) => setForm((current) => ({ ...current, keyPath }))}
                      />
                    </div>
                  </div>
                )}
              </div>
              <div className="mt-3 flex justify-end gap-2">
                <button
                  type="button"
                  data-ssh-test-connection
                  onClick={() => void testConnection()}
                  disabled={isTesting || isActioning}
                  className="flex h-8 items-center gap-1.5 rounded-md border border-border px-3 text-xs text-text-300 hover:bg-control-hover disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Network size={13} />
                  {isTesting ? t.sshTesting : t.sshTestConnection}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsFormOpen(false);
                    setError('');
                  }}
                  className="h-8 rounded-md border border-border px-3 text-xs text-text-300 hover:bg-control-hover"
                >
                  {t.sshCancel}
                </button>
                <button
                  type="button"
                  onClick={() => void save()}
                  disabled={isActioning}
                  className="h-8 rounded-md bg-accent px-3 text-xs text-accent-fg hover:bg-accent-hover disabled:cursor-not-allowed disabled:bg-control disabled:text-text-500"
                >
                  {form.id ? t.sshSave : t.sshAddConnection}
                </button>
              </div>
              {testResult !== null && (
                <div
                  data-ssh-test-result
                  className={`mt-2 rounded-md border px-3 py-2 text-xs leading-5 ${
                    testResult.ok
                      ? 'border-success/25 bg-success/10 text-success'
                      : 'border-danger/25 bg-danger/10 text-danger'
                  }`}
                >
                  {testResult.ok
                    ? t.sshTestOk
                    : `${t.sshTestFailed}: ${probeMessage(testResult.errorClass, form.authMethod === 'password')}`}
                  {testResult.ok && testResult.hostKeyWarning && (
                    <p data-ssh-host-key-warning className="mt-1 text-warning">
                      {t.sshHostKeyCheckDisabled}
                    </p>
                  )}
                </div>
              )}
              {pendingHostKey?.id === null && trustHostKey && dismissHostKey && (
                <SshHostKeyPrompt
                  zh={language === 'zh'}
                  hostKey={pendingHostKey.hostKey}
                  busy={isTrusting}
                  failed={trustFailed}
                  onTrust={() => void trustHostKey()}
                  onCancel={dismissHostKey}
                />
              )}
            </SettingsCard>
          )}

          <div className="grid gap-3">
            {connections.map((conn) => (
              <SettingsCard key={conn.id} data-ssh-saved-host className="p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="flex h-6 w-6 items-center justify-center rounded-md border border-border bg-control text-text-400">
                        <Terminal size={13} />
                      </span>
                      <div className="truncate text-sm font-medium text-text-100">{conn.name}</div>
                      {statusBadge(conn.status, t)}
                      <LiveSshLatencyPill
                        id={conn.id}
                        status={conn.status}
                        language={language === 'zh' ? 'zh' : 'en'}
                      />
                      {conn.errorClass && (
                        <span
                          data-ssh-error-class
                          className="inline-flex items-center rounded-full border border-danger/30 bg-danger/10 px-2 py-0.5 text-[10px] font-medium text-danger"
                        >
                          {t[ERROR_CLASS_LABEL_KEYS[conn.errorClass]] ?? conn.errorClass}
                        </span>
                      )}
                    </div>
                    <div className="mt-1.5 text-xs leading-5 text-text-400">
                      {conn.username}@{conn.host}:{conn.port}
                    </div>
                    <div className="mt-0.5 text-[11px] text-text-500">
                      {t.sshAuthMethod}:{' '}
                      {conn.authMethod === 'password'
                        ? t.sshAuthPassword
                        : conn.authMethod === 'key'
                          ? t.sshAuthKey
                          : t.sshAuthAgent}
                    </div>
                    {conn.remoteDirectory && (
                      <div className="mt-0.5 break-all text-[11px] text-text-500">
                        {conn.remoteDirectory}
                      </div>
                    )}
                    {conn.lastConnectedAt && (
                      <div className="mt-0.5 text-[11px] text-text-500">
                        {t.sshLastConnected}: {new Date(conn.lastConnectedAt).toLocaleString()}
                      </div>
                    )}
                    {conn.errorMessage && (
                      <div className="mt-1 text-[11px] text-danger">
                        {probeMessage(conn.errorClass, conn.authMethod === 'password')}
                      </div>
                    )}
                    {conn.errorClass === 'host-key-unknown' &&
                      reviewHostKey &&
                      pendingHostKey?.id !== conn.id && (
                        <button
                          type="button"
                          data-ssh-review-host-key
                          onClick={() => void reviewHostKey(conn)}
                          disabled={isActioning}
                          className="mt-2 flex h-8 items-center rounded-md border border-border px-2.5 text-xs text-text-300 hover:bg-control-hover disabled:opacity-50"
                        >
                          {language === 'zh' ? '查看并确认主机指纹' : 'Review host fingerprint'}
                        </button>
                      )}
                    {pendingHostKey?.id === conn.id && trustHostKey && dismissHostKey && (
                      <SshHostKeyPrompt
                        zh={language === 'zh'}
                        hostKey={pendingHostKey.hostKey}
                        busy={isTrusting}
                        failed={trustFailed}
                        onTrust={() => void trustHostKey()}
                        onCancel={dismissHostKey}
                      />
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {conn.status === 'connected' ? (
                      <button
                        type="button"
                        onClick={() => void disconnect(conn.id)}
                        disabled={isActioning}
                        className="flex h-8 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-text-300 hover:bg-control-hover"
                      >
                        <Unplug size={13} />
                        {t.sshDisconnect}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void connect(conn.id)}
                        disabled={isActioning || conn.status === 'connecting'}
                        className="flex h-8 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-text-300 hover:bg-control-hover disabled:opacity-50"
                      >
                        <Plug size={13} />
                        {conn.status === 'connecting' ? t.sshConnecting : t.sshConnect}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => openForm(conn)}
                      className="flex h-8 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-text-300 hover:bg-control-hover"
                    >
                      <Pencil size={13} />
                      {t.sshEdit}
                    </button>
                    <button
                      type="button"
                      onClick={() => void remove(conn.id)}
                      className="flex h-8 items-center gap-1.5 rounded-md border border-border px-2 text-xs text-text-300 hover:bg-control-hover"
                    >
                      <Trash2 size={13} />
                      {t.sshRemove}
                    </button>
                  </div>
                </div>
                {renderHostFooter?.(conn)}
                {conn.status === 'connected' && conn.remoteDirectory && (
                  <SshWorkspaceListing
                    key={`${conn.lastConnectedAt}:${conn.remoteDirectory}`}
                    id={conn.id}
                    t={t}
                  />
                )}
              </SettingsCard>
            ))}

            {connections.length === 0 && !isFormOpen && (
              <SettingsCard className="border-dashed border-border-subtle bg-panel/50 p-8 text-center text-xs text-text-500">
                {t.sshNoDesktop}
              </SettingsCard>
            )}
          </div>
        </SettingsSection>
      )}
    </div>
  );
}
