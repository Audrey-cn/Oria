import { getDesktopMode, subscribeDesktopMode } from '../model/desktopMode';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { ArrowLeftRight, Check, Minus, Monitor, Plus } from 'lucide-react';
import type {
  CompanionBootstrapFailure,
  CompanionRemoteOs,
  CompanionScreenStatus,
} from '@electron/shared/companion-screen';

function managedVncPort(os: CompanionRemoteOs, port: number) {
  return port === 5900 || (os === 'linux' && port === 5901);
}
import { copyText } from '@/shared/utils/helpers';
import { Button } from '@/shared/ui';
import { useBrowserViewOcclusion } from '@/shared/lib/browserViewOcclusion';
import {
  findCompanionHost,
  matchesCompanionHost,
  type BotSshConfigInput,
  type HostChoice,
  type useBotEnvironment,
} from '../hooks/useBotEnvironment';
import type { useCompanionScreen } from '../hooks/useCompanionScreen';
import { vncLockoutHint } from '../hooks/useDesktopConnection';
import { FeatureFirstUseHint } from '../../../shared/ui/FeatureFirstUseHint';
import { SshHostKeyPrompt, type SshHostKeyPromptInfo } from '../../../shared/ui/SshHostKeyPrompt';
import { BotGlassModal } from './BotGlassModal';

type Environment = ReturnType<typeof useBotEnvironment>;
type Screen = ReturnType<typeof useCompanionScreen>;
type Credentials = { username?: string; password?: string; remember?: boolean };

const bootstrapMessages: Record<CompanionBootstrapFailure, [string, string]> = {
  timeout: [
    '部署超时。请检查远端网络，或使用下方手动步骤。',
    'Deployment timed out. Check the remote network or follow the manual steps below.',
  ],
  permission: [
    '远端安装权限不足。请检查 SSH 账号的管理员或 sudo 权限。',
    'The SSH account lacks install permissions. Check its administrator or sudo access.',
  ],
  download: [
    '无法下载或验证远程画面安装包。请检查远端网络，或手动安装。',
    'Could not download or verify the screen-sharing package. Check the remote network or install it manually.',
  ],
  desktop: [
    '远程画面未能启动。请检查远端桌面会话，或使用下方手动步骤。',
    'Screen sharing did not start. Check the remote desktop session or follow the manual steps below.',
  ],
  install: [
    '部署未完成。请检查远端安装权限和桌面会话，或使用下方手动步骤。',
    'Deployment did not finish. Check remote install permissions and the desktop session, or follow the manual steps below.',
  ],
};
export interface ScreenChallenge {
  types: readonly string[];
  submit: (values: Credentials) => void;
}

const messages: Record<
  NonNullable<Environment['error'] | Environment['feedback']>,
  [string, string]
> = {
  runtimeUnavailable: ['终端运行服务不可用。', 'Terminal runtime is unavailable.'],
  configUnavailable: ['无法读取工作区配置。', 'Workspace configuration is unavailable.'],
  hostRequired: ['请输入 SSH 主机。', 'Enter an SSH host.'],
  hostInvalid: [
    '请输入有效的主机名、IP 地址或 SSH 别名。',
    'Enter a hostname, IP address or SSH alias.',
  ],
  userInvalid: ['请输入有效的 SSH 用户名。', 'Enter a valid SSH username.'],
  keyPathInvalid: [
    '请输入本机上的 SSH 密钥文件路径。',
    'Enter the path to your SSH identity file.',
  ],
  portInvalid: ['端口必须是 1 到 65535 之间的整数。', 'Enter a whole port number from 1 to 65535.'],
  saveFailed: ['无法保存副主机配置。', 'Could not save the companion host.'],
  selectFailed: ['无法切换终端。', 'Could not switch terminal routing.'],
  savedButNotSelected: [
    '副主机已保存，终端切换失败。',
    'Companion saved, but terminal routing could not be switched.',
  ],
  saved: ['副主机已保存。', 'Companion host saved.'],
  removeFailed: ['无法移除副主机。', 'Could not remove the companion host.'],
  localButNotRemoved: [
    '终端已切回本机，移除副主机失败。',
    'Terminal switched to local. Could not remove the companion host.',
  ],
  removed: ['副主机已移除。', 'Companion host removed.'],
  routed: ['终端设置已更新。', 'Terminal routing updated.'],
};

export function EnvironmentFeedback({ env, zh }: { env: Environment; zh: boolean }) {
  const message = env.error ?? env.feedback;
  if (!message) return null;
  return (
    <p className="bot-env-message" role={env.error ? 'alert' : 'status'}>
      {messages[message][zh ? 0 : 1]}
    </p>
  );
}

function HostList({
  choices,
  occupied,
  zh,
  busy,
  bind,
}: {
  choices: HostChoice[];
  occupied: boolean;
  zh: boolean;
  busy: boolean;
  bind: (choice: HostChoice) => void;
}) {
  return (
    <div className="bot-env-hosts">
      {choices.map((choice) => {
        const address = formatAddress(
          choice.resolvedAddress ?? choice.host,
          choice.sshUser,
          choice.sshPort
        );
        const copy = (
          <>
            <Monitor size={17} aria-hidden="true" />
            <span className="bot-env-host-copy">
              <strong>{choice.label}</strong>
              <small>{address}</small>
            </span>
          </>
        );
        const key = JSON.stringify([
          choice.sshHost,
          choice.sshUser,
          choice.sshPort,
          choice.sshKey,
          choice.remoteVncPort,
        ]);
        const reachability =
          choice.reachable === 'offline' ? (
            <span className="bot-env-offline">{zh ? '离线' : 'Offline'}</span>
          ) : choice.reachable === 'online' ? (
            <span className="bot-env-online">{zh ? '端口可达' : 'Port reachable'}</span>
          ) : null;
        if (choice.reachable === 'offline')
          return (
            <div key={key} className="bot-env-host">
              {copy}
              {reachability}
            </div>
          );
        return (
          <button
            key={key}
            type="button"
            className="bot-env-host"
            disabled={busy}
            aria-label={
              occupied
                ? zh
                  ? `切换到 ${choice.label}`
                  : `Switch to ${choice.label}`
                : zh
                  ? `绑定 ${choice.label}`
                  : `Bind ${choice.label}`
            }
            onClick={() => bind(choice)}
          >
            {copy}
            {reachability}
            {occupied ? (
              <span className="bot-env-host-switch">
                <ArrowLeftRight size={15} aria-hidden="true" />
                {zh ? '切换' : 'Switch'}
              </span>
            ) : (
              <Plus size={15} aria-hidden="true" />
            )}
          </button>
        );
      })}
    </div>
  );
}

export function formatAddress(host: string, user: string, port: number) {
  const address = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return (user ? user + '@' : '') + address + ':' + port;
}

function localizedScreenError(message: string | undefined, zh: boolean) {
  if (!message || !zh) return message;
  const translations: Record<string, string> = {
    'The SSH tunnel closed. Check the companion address and SSH connection.':
      'SSH 隧道已断开，请检查副主机地址、SSH 用户名/端口（可在下方「高级设置」中修改）或密钥认证。',
    'SSH authentication failed. Check the SSH user, identity file and agent.':
      'SSH 认证失败，请检查 SSH 用户名、密钥文件和认证代理。',
    'SSH host key verification failed. Verify the companion host key with your SSH client.':
      'SSH 主机密钥验证失败，请通过 SSH 客户端核实副主机的主机密钥。',
    'SSH host key changed. The connection was refused because the companion host may have been replaced or intercepted. Verify the host key with your SSH client.':
      '主机密钥已变更，已拒绝连接：副主机可能被替换或遭拦截。请通过 SSH 客户端核实主机密钥。',
    'SSH host key is not trusted yet. Confirm its fingerprint in Settings → Workspace & Development → SSH remote host management, then retry.':
      '主机指纹未确认。请在 设置 → 工作区与开发 → SSH 远程主机管理 中确认指纹后重试。',
    'SSH could not bind the local tunnel port. Reconnect to select another port.':
      'SSH 无法绑定本地隧道端口，请重新连接以选择其他端口。',
    'Tailscale SSH requires a browser approval check. Switch the Tailscale ACL to accept, or connect via sshd on port 8022.':
      'Tailscale SSH 需要在浏览器中确认。请将 Tailscale 访问控制规则改为 accept，或通过 8022 端口连接 sshd。',
    'Could not verify the Linux system, WSL distribution and working directory. Check the SSH alias.':
      '无法验证 Linux 系统、WSL 发行版或工作目录。请检查 SSH 别名。',
    'The SSH alias now points to another WSL distribution. Check the device binding.':
      'SSH 别名指向了其他 WSL 发行版，请核对设备绑定。',
    'SSH connection was refused. Check that sshd is running and the SSH port (22 or 8022) is correct.':
      'SSH 连接被拒绝。请确认 sshd 正在运行，并检查 SSH 端口（22 或 8022）是否正确。',
    'Could not reach the companion host. Check network or Tailscale connectivity and host address.':
      '无法访问副主机。请检查网络或 Tailscale 连接是否正常，并确认主机地址。',
    'SSH connection timed out. Check that the companion host is online and reachable.':
      'SSH 连接超时。请确认副主机已在线且网络可达。',
    'SSH port forwarding was refused. Check the companion SSH server’s forwarding settings.':
      'SSH 端口转发被拒绝，请检查副主机 SSH 服务器的转发设置。',
    'Timed out waiting for the SSH tunnel to open.': '等待 SSH 隧道建立超时，请检查连接。',
    'OpenSSH was not found on this device.': '此设备上未找到 OpenSSH。',
  };
  return translations[message] ?? message;
}

function SetupGuide({
  status,
  zh,
}: {
  status: Extract<CompanionScreenStatus, { state: 'needs_vnc_setup' }>;
  zh: boolean;
}) {
  const { setupGuide: guide, remoteOs } = status;
  const os = {
    windows: 'Windows',
    linux: 'Linux',
    darwin: 'macOS',
    unknown: zh ? '未知系统' : 'Unknown OS',
  }[remoteOs];
  const [copied, setCopied] = useState<boolean | null>(null);
  const steps = zh ? guide.instructionsZh : guide.instructions;
  return (
    <section className="bot-env-guide">
      <h3>
        {zh ? '开启屏幕共享' : 'Enable screen sharing'} · {os}
      </h3>
      <ol>
        {steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      {guide.command && <pre tabIndex={0}>{guide.command}</pre>}
      <button
        type="button"
        className="bot-env-link"
        onClick={async () => setCopied(await copyText(guide.command || steps.join('\n')))}
      >
        {copied ? <Check size={14} aria-hidden="true" /> : null}
        {copied
          ? zh
            ? '已复制'
            : 'Copied'
          : guide.command
            ? zh
              ? '复制命令'
              : 'Copy command'
            : zh
              ? '复制步骤'
              : 'Copy steps'}
      </button>
      {copied === false && (
        <p role="status">
          {zh ? '请选择上方文字并复制。' : 'Select and copy the instructions above.'}
        </p>
      )}
    </section>
  );
}

function ScreenSignIn({
  challenge,
  deviceName,
  address,
  zh,
  busy,
  onClose,
  onConnect,
  onShowSettings,
}: {
  challenge: ScreenChallenge;
  deviceName: string;
  address: string;
  zh: boolean;
  busy: boolean;
  onClose: () => void;
  onConnect: () => void;
  onShowSettings?: () => void;
}) {
  return (
    <form
      className="bot-env-fields"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        const data = new FormData(event.currentTarget);
        const credentials: Credentials = {};
        for (const key of ['username', 'password'] as const) {
          const entry = data.get(key);
          if (typeof entry === 'string') credentials[key] = entry;
        }
        credentials.remember = data.get('remember') === 'on';
        onClose();
        challenge.submit(credentials);
      }}
    >
      <h3>{zh ? '屏幕共享登录' : 'Screen sharing sign-in'}</h3>
      <p className="bot-env-sign-in-device">
        {deviceName} · {address}
      </p>
      {challenge.types.includes('username') && (
        <label>
          {zh ? '屏幕共享用户名' : 'Screen sharing username'}
          <input className="bot-modal-input" name="username" autoComplete="off" required />
        </label>
      )}
      {challenge.types.includes('password') && (
        <label>
          {zh ? '屏幕共享密码' : 'Screen sharing password'}
          <input
            className="bot-modal-input"
            name="password"
            type="password"
            maxLength={128}
            autoComplete="off"
            required
          />
        </label>
      )}
      {challenge.types.includes('password') && (
        <label className="bot-env-remember">
          <input type="checkbox" name="remember" defaultChecked />
          <span>
            {zh
              ? '记住此副主机屏幕密码（本机加密存储）'
              : 'Remember screen password (encrypted on this device)'}
          </span>
        </label>
      )}
      <div className="bot-env-actions bot-env-signin-actions flex-wrap">
        <div className="bot-env-signin-links">
          <button
            type="button"
            className="bot-env-link"
            disabled={busy}
            onClick={() => onConnect()}
          >
            {zh ? '重新自动连接' : 'Reconnect'}
          </button>
          {onShowSettings && (
            <button type="button" className="bot-env-link" onClick={onShowSettings}>
              {zh ? '管理设备' : 'Manage devices'}
            </button>
          )}
        </div>
        <button className="bot-env-primary" type="submit" disabled={busy}>
          {zh ? '登录' : 'Sign in'}
        </button>
      </div>
    </form>
  );
}

interface ModalProps {
  env: Environment;
  boundDevices: readonly BotSshConfigInput[];
  screen: Screen;
  zh: boolean;
  challenge: ScreenChallenge | null;
  preferSettings?: boolean;
  onShowSettings?: () => void;
  onShowAuth?: () => void;
  screenFailed: boolean;
  screenError?: string;
  onClose: () => void;
  onSignedIn: () => void;
  onRemove: () => void;
  onDisconnect: () => Promise<void>;
  onConnect: (password?: string) => void;
  onBootstrap: () => void;
  onSaved: (input: BotSshConfigInput, password: string, keepOpen: boolean) => void;
}

export function CompanionDeviceModal({
  env,
  boundDevices,
  screen,
  zh,
  challenge,
  preferSettings = false,
  onShowSettings,
  onShowAuth,
  screenFailed,
  screenError,
  onClose,
  onSignedIn,
  onRemove,
  onDisconnect,
  onConnect,
  onBootstrap,
  onSaved,
}: ModalProps) {
  useBrowserViewOcclusion(true);
  const [choices, setChoices] = useState<HostChoice[] | null>(null);
  const { deviceAlias, sshHost, sshUser, sshPort, sshKey, remoteVncPort } = env.config;
  const savedDraft = useMemo(
    () => ({
      deviceAlias,
      sshHost,
      sshUser,
      sshPort: String(sshPort),
      sshKey,
      remoteVncPort: String(remoteVncPort),
    }),
    [deviceAlias, sshHost, sshUser, sshPort, sshKey, remoteVncPort]
  );
  const [draft, setDraft] = useState(savedDraft);
  useEffect(() => {
    setDraft(savedDraft);
  }, [savedDraft]);
  const [password, setPassword] = useState('');
  const [routing, setRouting] = useState<boolean | null>(null);
  const { discoverHosts } = env;
  const [scan, setScan] = useState(0);
  useEffect(() => {
    let live = true;
    void discoverHosts().then((result) => {
      if (live) setChoices(result);
    });
    return () => {
      live = false;
    };
  }, [discoverHosts, scan]);
  const busy = env.saving || env.loading || !!screen.action;
  const route = routing ?? env.terminal?.active === 'ssh';
  const routeControl = (
    <label className="bot-env-route">
      <input
        type="checkbox"
        role="switch"
        checked={route}
        disabled={busy || !env.canRoute(route ? 'local' : 'ssh')}
        onChange={(event) => setRouting(event.target.checked)}
      />
      {zh ? '用此主机运行这个 Bot 的终端' : 'Route this Bot’s terminal to this host'}
    </label>
  );
  const edit = (field: keyof typeof draft, value: string) => {
    env.clearFeedback();
    setDraft((old) => ({ ...old, [field]: value }));
  };
  const [hostKeyGate, setHostKeyGate] = useState<{
    input: BotSshConfigInput;
    password: string;
    keepOpen: boolean;
    hostKey: SshHostKeyPromptInfo;
  } | null>(null);
  const [hostKeyChanged, setHostKeyChanged] = useState<string | null>(null);
  const [trustingKey, setTrustingKey] = useState(false);
  const [trustFailed, setTrustFailed] = useState(false);
  /** False when the host's key is unknown: the fingerprint prompt then blocks the bind. */
  async function hostKeyAllowsBinding(
    input: BotSshConfigInput,
    transientPassword: string,
    keepOpen: boolean
  ) {
    const probe = window.electronAPI?.ssh?.test;
    if (!probe || !input.sshHost) return true;
    try {
      const result = await probe({
        name: input.sshHost,
        host: input.sshHost,
        port: input.sshPort,
        username: input.sshUser,
        authMethod: 'agent',
      });
      if (!result.ok && result.errorClass === 'host-key-unknown' && result.hostKey) {
        setTrustFailed(false);
        setHostKeyChanged(null);
        setHostKeyGate({
          input,
          password: transientPassword,
          keepOpen,
          hostKey: result.hostKey,
        });
        return false;
      }
      if (!result.ok && result.errorClass === 'host-key-changed') {
        setHostKeyChanged(input.sshHost);
        return false;
      }
    } catch {
      // Other probe failures (auth, reachability) are reported by the connect flow itself.
    }
    return true;
  }
  function save(input: BotSshConfigInput, transientPassword: string, keepOpen = false) {
    const commit = async () => {
      if (await env.save(input, routing)) onSaved(input, transientPassword, keepOpen);
    };
    // No probe available (older shell, SSH disabled in tests): bind exactly as before, with no
    // extra await between the click and env.save.
    if (!window.electronAPI?.ssh?.test || !input.sshHost) return commit();
    return hostKeyAllowsBinding(input, transientPassword, keepOpen).then((allowed) =>
      allowed ? commit() : undefined
    );
  }
  async function trustGate() {
    const trust = window.electronAPI?.ssh?.trustHostKey;
    if (!hostKeyGate || !trust) return;
    setTrustingKey(true);
    setTrustFailed(false);
    try {
      const { hostKey, input, password: gatedPassword, keepOpen } = hostKeyGate;
      const outcome = await trust({
        host: hostKey.host,
        port: hostKey.port,
        hostKeyAlias: hostKey.hostKeyAlias,
        fingerprints: hostKey.keys.map((key) => key.fingerprint),
      });
      if (!outcome.ok) {
        setTrustFailed(true);
        return;
      }
      setHostKeyGate(null);
      if (await env.save(input, routing)) onSaved(input, gatedPassword, keepOpen);
    } catch {
      setTrustFailed(true);
    } finally {
      setTrustingKey(false);
    }
  }
  const occupied = !!sshHost;
  function bind(choice: HostChoice) {
    const { sshHost, sshUser, sshPort, sshKey } = choice;
    const alias =
      choice.deviceAlias !== sshHost ? choice.deviceAlias || choice.label : choice.label;
    const deviceAlias = alias !== sshHost ? alias : '';
    void save(
      {
        sshHost,
        sshUser,
        sshPort,
        sshKey,
        deviceAlias,
        remoteVncPort:
          choice.remoteVncPort ??
          (sshHost === env.config.sshHost ? env.config.remoteVncPort : 5900),
      },
      '',
      occupied
    );
  }
  // A manually configured host might never appear in discovery, but remains
  // available after it leaves the active slot.
  const known = [...(choices ?? [])];
  const savedDevices =
    env.detached && env.defaultConfig.sshHost ? [...boundDevices, env.defaultConfig] : boundDevices;
  for (const config of choices ? savedDevices : []) {
    if (known.some((choice) => matchesCompanionHost(config, choice))) continue;
    known.push({
      ...config,
      host: config.sshHost,
      label: config.deviceAlias || config.sshHost,
      reachable: 'unknown',
    });
  }
  const available = occupied
    ? known.filter((choice) => !matchesCompanionHost(env.config, choice))
    : known;
  const offline = available.filter((c) => c.reachable === 'offline');
  const online = available.filter((c) => c.reachable === 'online');
  const unknown = available.filter((c) => c.reachable === 'unknown');
  const scopeLabel = {
    default: zh ? '全局默认' : 'Shared default',
    inherited: zh ? '跟随默认' : 'Following default',
    override: zh ? '此 Bot 专属' : 'Bot override',
    none: '',
  }[env.bindingMode];
  const defaultName = env.defaultConfig.deviceAlias || env.defaultConfig.sshHost;
  const canFollowDefault = !env.isDefaultProfile && !!env.defaultConfig.sshHost;
  const knownLabel = zh ? '已知设备' : 'Known devices';
  const { status, failure } = screen;
  const message = failure?.message || (status.state === 'error' ? status.message : screenError);
  const sameEndpoint =
    draft.sshHost.trim() === env.config.sshHost &&
    draft.sshUser.trim() === env.config.sshUser &&
    Number(draft.sshPort) === env.config.sshPort &&
    draft.sshKey.trim() === env.config.sshKey &&
    Number(draft.remoteVncPort) === env.config.remoteVncPort;
  const connect = () => onConnect(sameEndpoint ? password : undefined);
  const discoveredHost = findCompanionHost(env.config, choices);
  const deviceName = env.config.deviceAlias || discoveredHost?.label || env.config.sshHost;
  const resolvedHost =
    discoveredHost?.resolvedAddress ?? discoveredHost?.host ?? env.config.sshHost;
  const address = formatAddress(
    resolvedHost,
    env.config.sshUser || discoveredHost?.sshUser || '',
    env.config.sshPort
  );
  const setup = status.state === 'needs_vnc_setup' ? status : null;
  const deploying =
    screen.action === 'bootstrap' ||
    (status.state === 'connecting' && status.phase === 'deploying');
  const connecting = screen.action === 'connect' || status.state === 'connecting';
  const desktopMode = useSyncExternalStore(subscribeDesktopMode, () =>
    getDesktopMode(status.state === 'connected' ? status.wsUrl : undefined)
  );
  const statusKind =
    connecting || deploying
      ? 'connecting'
      : screenFailed || failure || status.state === 'error' || setup?.bootstrapFailed
        ? 'error'
        : status.state === 'connected'
          ? desktopMode
            ? 'connected'
            : 'tunnel'
          : status.state === 'disconnected' && screen.reachable === 'online'
            ? 'standby'
            : 'disconnected';
  const statusLabel = {
    standby: zh ? 'SSH 端口可达' : 'SSH port reachable',
    tunnel: zh ? '隧道已连接 · 画面待验证' : 'Tunnel connected · Screen unverified',
    connected:
      desktopMode === 'human control'
        ? zh
          ? '屏幕已连接 · 接管中'
          : 'Screen connected · In control'
        : zh
          ? '屏幕已连接 · 只读'
          : 'Screen connected · View only',
    connecting: zh ? '连接中…' : 'Connecting…',
    disconnected: zh ? '未连接' : 'Disconnected',
    error: zh ? '连接失败' : 'Connection failed',
  }[statusKind];
  const cancelling = screen.action === 'disconnect' && connecting;
  const canBootstrap =
    setup &&
    (setup.remoteOs === 'windows' || setup.remoteOs === 'linux') &&
    managedVncPort(setup.remoteOs, setup.remoteVncPort ?? 5900) &&
    !!window.electronAPI?.sandbox?.bootstrapRemoteVnc;
  const title = env.config.sshHost
    ? zh
      ? '管理副主机'
      : 'Manage companion'
    : zh
      ? '连接副主机'
      : 'Connect companion';
  const showingSignIn = !!challenge && !preferSettings;
  return (
    <BotGlassModal title={title} onClose={onClose} busy={env.saving} className="bot-env-modal">
      <FeatureFirstUseHint featureId="remote-ssh" language={zh ? 'zh' : 'en'} />
      {hostKeyChanged && (
        <p
          role="alert"
          className="mt-2 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger"
        >
          {zh
            ? `${hostKeyChanged} 的主机密钥与已记录的不一致，主机可能被替换或遭拦截，已拒绝绑定。请通过可信渠道核实后再处理。`
            : `The host key of ${hostKeyChanged} differs from the recorded one. It may have been replaced or intercepted, so binding was refused. Verify it through a trusted channel first.`}
        </p>
      )}
      {hostKeyGate && (
        <SshHostKeyPrompt
          zh={zh}
          hostKey={hostKeyGate.hostKey}
          busy={trustingKey}
          failed={trustFailed}
          onTrust={() => void trustGate()}
          onCancel={() => setHostKeyGate(null)}
        />
      )}
      {showingSignIn && (
        <ScreenSignIn
          challenge={challenge}
          deviceName={deviceName}
          address={address}
          busy={busy}
          onClose={onSignedIn}
          onConnect={onConnect}
          onShowSettings={onShowSettings}
          zh={zh}
        />
      )}
      {!showingSignIn && (
        <>
          {env.config.sshHost && (
            <section className="bot-env-screen-settings">
              <div className="bot-env-active-heading bot-env-host">
                <Monitor size={17} aria-hidden="true" />
                <span className="bot-env-active-copy">
                  <span className="bot-env-active-name">
                    <strong>{deviceName}</strong>
                    <span className="bot-env-scope">{scopeLabel}</span>
                  </span>
                  <small>{address}</small>
                </span>
                <span className="bot-env-status" data-state={statusKind}>
                  {statusLabel}
                </span>
                <button
                  type="button"
                  className="bot-env-active-remove"
                  aria-label={zh ? '移除设备' : 'Remove device'}
                  title={zh ? '移除设备' : 'Remove device'}
                  disabled={
                    busy ||
                    (env.bindingMode !== 'inherited' &&
                      (!env.canConfigure ||
                        (env.terminal?.active !== 'local' && !env.canRoute('local'))))
                  }
                  onClick={onRemove}
                >
                  <Minus size={15} aria-hidden="true" />
                </button>
              </div>
              {env.bindingMode === 'override' && (
                <div className="bot-env-scope-actions">
                  <button
                    type="button"
                    className="bot-env-link"
                    disabled={busy || !env.canConfigure}
                    onClick={() => void env.applyAsDefault(env.config, routing)}
                  >
                    {zh ? '设为全部 Bot 默认' : 'Set as default for all Bots'}
                  </button>
                  {canFollowDefault && (
                    <button
                      type="button"
                      className="bot-env-link"
                      disabled={busy || !env.canConfigure}
                      onClick={() => void env.followDefault()}
                    >
                      {zh ? '恢复跟随默认' : 'Follow default'}
                    </button>
                  )}
                </div>
              )}
              {(deploying || connecting) && (
                <div className="flex flex-wrap items-center gap-2">
                  <p className="bot-env-message" role="status">
                    {cancelling
                      ? zh
                        ? '正在取消…'
                        : 'Cancelling…'
                      : deploying
                        ? zh
                          ? '正在通过 SSH 部署远程画面…'
                          : 'Deploying the remote screen over SSH…'
                        : status.state === 'connecting' && status.phase === 'waking'
                          ? zh
                            ? 'SSH 已连通，正在唤醒远程画面…'
                            : 'SSH connected. Waking the remote screen…'
                          : zh
                            ? '正在连接副主机画面…'
                            : 'Connecting to the companion screen…'}
                  </p>
                  {!cancelling && window.electronAPI?.sandbox?.companionScreenDisconnect && (
                    <button
                      type="button"
                      className="bot-env-link"
                      onClick={() => void onDisconnect()}
                    >
                      {zh ? (deploying ? '取消部署' : '取消连接') : 'Cancel'}
                    </button>
                  )}
                </div>
              )}
              {setup && screen.action !== 'bootstrap' && (
                <p className="bot-env-message" role="status">
                  {zh
                    ? `SSH 已连通，端口 ${setup.remoteVncPort ?? 5900} 未启动。`
                    : `SSH connected. Screen sharing is unavailable on port ${setup.remoteVncPort ?? 5900}.`}
                </p>
              )}
              {setup?.bootstrapFailed && screen.action !== 'bootstrap' && (
                <p className="bot-env-error" role="alert">
                  {bootstrapMessages[setup.bootstrapFailure ?? 'install'][zh ? 0 : 1]}
                </p>
              )}
              {(failure || screenFailed || status.state === 'error') && (
                <p className="bot-env-error" role="alert">
                  {failure?.action === 'bootstrap'
                    ? zh
                      ? '无法部署远程画面。'
                      : 'Could not deploy the remote screen.'
                    : failure?.action === 'disconnect'
                      ? zh
                        ? '未能断开画面。'
                        : 'Could not disconnect the screen.'
                      : zh
                        ? '无法连接副主机画面。'
                        : 'Could not connect the companion screen.'}{' '}
                  {vncLockoutHint(message, zh ? 'zh' : 'en') ?? localizedScreenError(message, zh)}{' '}
                  <button
                    type="button"
                    className="bot-env-link"
                    disabled={busy || !window.electronAPI?.sandbox?.companionScreenConnect}
                    onClick={connect}
                  >
                    {zh ? '重试' : 'Retry'}
                  </button>
                </p>
              )}
              {status.state === 'bridgeUnavailable' && (
                <p role="status">
                  {zh
                    ? '请在 Oria 桌面应用中连接副主机画面。'
                    : 'Open Oria Desktop to connect the companion screen.'}
                </p>
              )}
              <div className="bot-env-actions flex-wrap">
                {challenge && onShowAuth && (
                  <Button size="sm" disabled={busy} onClick={onShowAuth}>
                    {zh ? '输入屏幕共享密码' : 'Enter screen password'}
                  </Button>
                )}
                {(failure || screenFailed || status.state === 'error') && !setup && (
                  <Button
                    size="sm"
                    disabled={busy || !window.electronAPI?.sandbox?.companionScreenConnect}
                    onClick={connect}
                  >
                    {zh ? '重试连接' : 'Retry connection'}
                  </Button>
                )}
                {setup && (
                  <Button
                    size="sm"
                    disabled={busy || !window.electronAPI?.sandbox?.companionScreenConnect}
                    onClick={connect}
                  >
                    {zh ? '已开启，重新连接' : 'Enabled, reconnect'}
                  </Button>
                )}
                {canBootstrap && (
                  <Button size="sm" disabled={busy || !sameEndpoint} onClick={onBootstrap}>
                    {zh ? '一键通过 SSH 部署并唤醒' : 'Deploy and wake via SSH'}
                  </Button>
                )}
              </div>
              {setup && <SetupGuide zh={zh} status={setup} />}
            </section>
          )}
          {!occupied && canFollowDefault && (
            <button
              type="button"
              className="bot-env-link"
              disabled={busy}
              onClick={() => void env.followDefault()}
            >
              {zh ? `恢复跟随默认（${defaultName}）` : `Follow default (${defaultName})`}
            </button>
          )}
          <section className="bot-env-discovery" aria-label={knownLabel}>
            <div className="bot-env-discovery-heading">
              <h3>{knownLabel}</h3>
              <button
                type="button"
                className="bot-env-link"
                disabled={busy || choices === null}
                onClick={() => {
                  setChoices(null);
                  setScan((value) => value + 1);
                }}
              >
                {zh ? '↻ 重新扫描' : '↻ Rescan'}
              </button>
            </div>
            {choices === null && <p role="status">{zh ? '正在检查设备…' : 'Checking devices…'}</p>}
            {choices !== null && available.length === 0 && (
              <p>
                {occupied && known.length
                  ? zh
                    ? '暂无其他可切换设备'
                    : 'No other devices to switch to'
                  : zh
                    ? '未发现设备，可在高级设置中添加主机。'
                    : 'No devices found. Add a host in advanced settings.'}
              </p>
            )}
            <HostList
              choices={online}
              occupied={occupied}
              zh={zh}
              busy={busy || !env.canConfigure}
              bind={bind}
            />
            {!!unknown.length && (
              <div>
                <p>{zh ? '已保存 · 尚未探测' : 'Saved · Reachability unknown'}</p>
                <HostList
                  choices={unknown}
                  occupied={occupied}
                  zh={zh}
                  busy={busy || !env.canConfigure}
                  bind={bind}
                />
              </div>
            )}
            {!!offline.length && (
              <details>
                <summary>
                  {zh ? '不可达主机' : 'Unreachable hosts'} ({offline.length})
                </summary>
                <HostList choices={offline} occupied={occupied} zh={zh} busy={busy} bind={bind} />
              </details>
            )}
          </section>
          <details
            className="bot-env-advanced"
            open={choices !== null && available.length === 0 && !occupied}
          >
            <summary>{zh ? '高级设置' : 'Advanced settings'}</summary>
            <form
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void save(
                  {
                    ...draft,
                    sshPort: Number(draft.sshPort),
                    remoteVncPort: Number(draft.remoteVncPort),
                  },
                  password
                );
              }}
            >
              <fieldset className="bot-env-fields" disabled={busy || !env.canConfigure}>
                <label>
                  {zh ? '设备别名（可选）' : 'Device alias (optional)'}
                  <input
                    className="bot-modal-input"
                    maxLength={128}
                    placeholder={draft.sshHost}
                    value={draft.deviceAlias ?? ''}
                    onChange={(event) => edit('deviceAlias', event.target.value)}
                  />
                </label>
                <label>
                  {zh ? '主机' : 'Host'}
                  <input
                    className="bot-modal-input"
                    maxLength={255}
                    required
                    value={draft.sshHost}
                    onChange={(e) => edit('sshHost', e.target.value)}
                  />
                </label>
                <label>
                  {zh ? 'SSH 用户（可选）' : 'SSH user (optional)'}
                  <input
                    className="bot-modal-input"
                    maxLength={128}
                    value={draft.sshUser}
                    onChange={(e) => edit('sshUser', e.target.value)}
                  />
                </label>
                <div className="bot-env-ports">
                  <label>
                    {zh ? 'SSH 端口' : 'SSH port'}
                    <input
                      className="bot-modal-input"
                      type="number"
                      value={draft.sshPort}
                      onChange={(e) => edit('sshPort', e.target.value)}
                    />
                  </label>
                  <label>
                    {zh ? '远程 VNC 端口' : 'Remote VNC port'}
                    <input
                      className="bot-modal-input"
                      type="number"
                      value={draft.remoteVncPort}
                      onChange={(e) => edit('remoteVncPort', e.target.value)}
                    />
                  </label>
                </div>
                <label>
                  {zh ? 'SSH 密钥路径（可选）' : 'SSH key path (optional)'}
                  <input
                    className="bot-modal-input"
                    maxLength={4096}
                    value={draft.sshKey}
                    onChange={(e) => edit('sshKey', e.target.value)}
                  />
                </label>
                <label>
                  {zh ? 'VNC 密码（仅本次，可选）' : 'VNC password (optional, for this connection)'}
                  <input
                    className="bot-modal-input"
                    type="password"
                    maxLength={128}
                    autoComplete="off"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </label>
                {routeControl}
                <div className="bot-env-actions">
                  <button type="submit" className="bot-env-primary">
                    {zh ? '保存' : 'Save'}
                  </button>
                </div>
              </fieldset>
            </form>
          </details>
        </>
      )}
      <EnvironmentFeedback env={env} zh={zh} />
    </BotGlassModal>
  );
}
