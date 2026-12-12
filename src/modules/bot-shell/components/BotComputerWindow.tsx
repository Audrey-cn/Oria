import { Eye, Minimize2, MousePointer2 } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { isCompanionScreenUrl } from '../model/companionScreenUrl';
import {
  useDesktopConnection,
  type Credentials,
  type DesktopConnectionProps,
} from '../hooks/useDesktopConnection';
import { companionScreenOptions, readCompanionConfig } from '../hooks/useBotEnvironment';
import '@/styles/obsidian-tokens.css';
import './bot-computer-window.css';

const labels = {
  en: {
    language: 'en' as const,
    title: 'Companion computer',
    close: 'Shrink',
    view: 'View Only',
    control: 'Take Control',
    mode: 'Desktop input',
    fit: 'Fit',
    fill: 'Fill',
    display: 'Display mode',
    connecting: 'Connecting to desktop…',
    disconnected: 'Desktop disconnected',
    failed: 'Desktop connection failed',
    setup: 'Set up the desktop in device settings.',
    retry: 'Reconnect',
    signIn: 'Sign in to the desktop',
    username: 'Username',
    password: 'Password',
    submit: 'Sign in',
  },
  zh: {
    language: 'zh' as const,
    title: '副主机电脑',
    close: '缩回',
    view: '仅观看',
    control: '接管',
    mode: '桌面输入',
    fit: '适应',
    fill: '铺满',
    display: '显示模式',
    connecting: '正在连接桌面…',
    disconnected: '桌面已断开',
    failed: '桌面连接失败',
    setup: '请在设备设置中配置桌面。',
    retry: '重新连接',
    signIn: '登录桌面',
    username: '用户名',
    password: '密码',
    submit: '登录',
  },
};

type Copy = (typeof labels)[keyof typeof labels];
type Session = DesktopConnectionProps['session'];
type Challenge = { types: readonly string[]; submit: (values: Credentials) => void };

function reportScreenConnection(connected: boolean) {
  void window.electronAPI?.sandbox?.computerWindowSetConnection?.(connected).catch(() => {});
}

function RemoteDesktop({
  session,
  takeover,
  t,
  retry,
  displayMode,
}: {
  session: Session;
  takeover: boolean;
  t: Copy;
  retry: (freshCredentials: boolean) => void;
  displayMode: 'fit' | 'fill';
}) {
  const credentials = useRef<Credentials>(
    session.vncPassword ? { password: session.vncPassword } : {}
  );
  const manualCredentials = useRef<Credentials | null>(null);
  const [challenge, setChallenge] = useState<Challenge | null>(null);
  const firstField = useRef<HTMLInputElement>(null);
  const { target, connection, errorReason } = useDesktopConnection<HTMLDivElement>(
    {
      session,
      credentials,
      // macOS screensharingd can freeze framebuffer updates on RFB SetDesktopSize.
      resizeSession: session.remoteOs !== 'darwin',
      language: t.language,
      onCredentialsRequired: (types, submit) => setChallenge({ types, submit }),
      onScreenConnected: () => {
        const verified = manualCredentials.current;
        if (verified?.password) {
          void window.electronAPI?.sandbox
            ?.companionScreenSaveCredential?.({
              host: session.host,
              ...(session.user !== undefined ? { user: session.user } : {}),
              ...(session.port !== undefined ? { port: session.port } : {}),
              ...(session.keyPath !== undefined ? { keyPath: session.keyPath } : {}),
              ...(session.remoteVncPort !== undefined
                ? { remoteVncPort: session.remoteVncPort }
                : {}),
              ...(session.wslDistro !== undefined ? { wslDistro: session.wslDistro } : {}),
              password: verified.password,
              remember: verified.remember ?? true,
            })
            .catch(() => {});
          manualCredentials.current = null;
        }
      },
      onScreenError: (reason) => {
        manualCredentials.current = null;
        setChallenge(null);
        if (reason && /auth|security|校验|验证/i.test(reason)) {
          void window.electronAPI?.sandbox
            ?.companionScreenClearCredential?.({
              host: session.host,
              ...(session.user !== undefined ? { user: session.user } : {}),
              ...(session.port !== undefined ? { port: session.port } : {}),
              ...(session.keyPath !== undefined ? { keyPath: session.keyPath } : {}),
              ...(session.remoteVncPort !== undefined
                ? { remoteVncPort: session.remoteVncPort }
                : {}),
              ...(session.wslDistro !== undefined ? { wslDistro: session.wslDistro } : {}),
            })
            .catch(() => {});
        }
      },
    },
    !takeover,
    0,
    !challenge
  );

  useEffect(() => {
    if (challenge) firstField.current?.focus();
  }, [challenge]);
  useEffect(() => {
    reportScreenConnection(connection === 'connected' && !challenge);
  }, [challenge, connection]);
  return (
    <>
      <div
        ref={target}
        className="bot-computer-screen"
        data-display-mode={displayMode}
        inert={!takeover || !!challenge}
      />
      {challenge ? (
        <form
          className="bot-computer-signin"
          aria-label={t.signIn}
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            const values: Credentials = {};
            if (challenge.types.includes('username'))
              values.username = String(data.get('username') ?? '');
            if (challenge.types.includes('password'))
              values.password = String(data.get('password') ?? '');
            values.remember = data.get('remember') === 'on';
            manualCredentials.current = values;
            if (values.password) {
              void window.electronAPI?.sandbox
                ?.companionScreenSaveCredential?.({
                  host: session.host,
                  ...(session.user !== undefined ? { user: session.user } : {}),
                  ...(session.port !== undefined ? { port: session.port } : {}),
                  ...(session.keyPath !== undefined ? { keyPath: session.keyPath } : {}),
                  ...(session.remoteVncPort !== undefined
                    ? { remoteVncPort: session.remoteVncPort }
                    : {}),
                  ...(session.wslDistro !== undefined ? { wslDistro: session.wslDistro } : {}),
                  password: values.password,
                  remember: values.remember ?? true,
                })
                .catch(() => {});
            }
            challenge.submit(values);
            setChallenge(null);
          }}
        >
          <strong className="bot-computer-signin-title">{t.signIn}</strong>
          {challenge.types.map((type, index) => (
            <label key={type} className="bot-computer-signin-field">
              <span>{type === 'username' ? t.username : t.password}</span>
              <input
                ref={index === 0 ? firstField : undefined}
                name={type}
                type={type === 'password' ? 'password' : 'text'}
                autoComplete={type === 'password' ? 'current-password' : 'username'}
                required
              />
            </label>
          ))}
          {challenge.types.includes('password') && (
            <label className="bot-computer-signin-remember">
              <input type="checkbox" name="remember" defaultChecked />
              <span>
                {t.language === 'zh'
                  ? '记住此副主机屏幕密码（本机加密存储）'
                  : 'Remember screen password (encrypted on this device)'}
              </span>
            </label>
          )}
          <button type="submit" className="bot-computer-signin-submit">
            {t.submit}
          </button>
        </form>
      ) : (
        connection !== 'connected' && (
          <div className="bot-computer-status">
            <span role="status">{errorReason ?? t[connection]}</span>
            {connection !== 'connecting' && (
              <button onClick={() => retry(connection === 'failed')}>{t.retry}</button>
            )}
          </div>
        )
      )}
    </>
  );
}

function DesktopStage({
  takeover,
  t,
  displayMode,
}: {
  takeover: boolean;
  t: Copy;
  displayMode: 'fit' | 'fill';
}) {
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<
    Session | 'connecting' | 'disconnected' | 'failed' | 'setup'
  >('connecting');
  const lastSessionRef = useRef<Session | null>(null);
  const rejectedUrl = useRef<string | null>(null);
  useEffect(() => {
    if (typeof status === 'string') reportScreenConnection(false);
  }, [status]);
  useEffect(() => {
    let active = true;
    let shouldReconnect = attempt > 0;
    let poll: number | undefined;
    async function readSession() {
      try {
        const api = window.electronAPI;
        const sandbox = api?.sandbox;
        const result = await sandbox?.companionScreenStatus?.();
        if (!active) return;
        if (
          shouldReconnect &&
          sandbox?.companionScreenConnect &&
          (result?.state === 'disconnected' || result?.state === 'error')
        ) {
          shouldReconnect = false;
          const saved = lastSessionRef.current ?? (result.state === 'error' ? result : null);
          const config = saved ? undefined : await readCompanionConfig(api?.oriaCoreRuntime, null);
          if (!active) return;
          const options = saved
            ? {
                host: saved.host,
                user: saved.user,
                port: saved.port,
                keyPath: saved.keyPath,
                remoteVncPort: saved.remoteVncPort,
                wslDistro: saved.wslDistro,
              }
            : config && companionScreenOptions(config);
          if (options?.host) {
            setStatus('connecting');
            await sandbox.companionScreenConnect(options);
            if (active) void readSession();
            return;
          }
        }
        switch (result?.state) {
          case 'connected':
            if (!isCompanionScreenUrl(result.wsUrl)) setStatus('failed');
            else {
              lastSessionRef.current = result;
              setStatus(
                result.wsUrl === rejectedUrl.current ? { ...result, vncPassword: null } : result
              );
            }
            break;
          case 'connecting':
            setStatus('connecting');
            poll = window.setTimeout(readSession, 2000);
            break;
          case 'needs_vnc_setup':
            setStatus('setup');
            break;
          case 'disconnected':
            setStatus('disconnected');
            break;
          default:
            setStatus('failed');
        }
      } catch {
        if (active) setStatus('failed');
      }
    }
    void readSession();
    return () => {
      active = false;
      window.clearTimeout(poll);
    };
  }, [attempt]);
  function retry(freshCredentials: boolean) {
    rejectedUrl.current = freshCredentials && typeof status !== 'string' ? status.wsUrl : null;
    setStatus('connecting');
    setAttempt((count) => count + 1);
  }
  if (typeof status !== 'string') {
    return (
      <RemoteDesktop
        key={`${status.wsUrl}:${attempt}`}
        session={status}
        takeover={takeover}
        t={t}
        retry={retry}
        displayMode={displayMode}
      />
    );
  }
  return (
    <div className="bot-computer-status">
      <span role="status">{t[status]}</span>
      {status !== 'connecting' && <button onClick={() => retry(false)}>{t.retry}</button>}
    </div>
  );
}

export function BotComputerWindow() {
  const query = new URLSearchParams(window.location.search);
  const language = query.get('lang') === 'zh' ? 'zh' : 'en';
  const t = labels[language];
  const title = query.get('title')?.trim() || t.title;
  const [takeover, setTakeover] = useState(query.get('mode') === 'takeover');
  const [displayMode, setDisplayMode] = useState<'fit' | 'fill'>('fit');
  const modeRevision = useRef(0);
  const sandbox = window.electronAPI?.sandbox;

  useLayoutEffect(() => {
    document.title = title;
    document.documentElement.lang = language === 'zh' ? 'zh-CN' : 'en';
    let active = true;
    const revision = modeRevision.current;
    const off = sandbox?.onComputerWindowMode?.((mode) => {
      if (!active) return;
      modeRevision.current++;
      setTakeover(mode.takeover);
    });
    // did-finish-load can precede React's mount. Recover a refocus request
    // from that interval, unless a newer event or local click already won.
    void sandbox
      ?.computerWindowStatus?.()
      .then((state) => {
        if (active && revision === modeRevision.current && state.open) setTakeover(state.takeover);
      })
      .catch(() => {});
    return () => {
      active = false;
      off?.();
    };
  }, [language, title, sandbox]);

  function changeMode(next: boolean) {
    modeRevision.current++;
    setTakeover(next);
    void sandbox?.computerWindowSetMode?.({ takeover: next }).catch(() => {});
  }
  return (
    <main className="bot-computer-window">
      <header className="bot-computer-titlebar">
        <button type="button" aria-label={t.close} title={t.close} onClick={() => window.close()}>
          <Minimize2 size={15} aria-hidden="true" /> {t.close}
        </button>
      </header>
      <div className="bot-computer-stage-space">
        <section className="bot-computer-stage" aria-label={title}>
          <DesktopStage t={t} takeover={takeover} displayMode={displayMode} />
        </section>
      </div>
      <footer className="bot-computer-footer">
        <div className="bot-computer-modes" role="group" aria-label={t.mode}>
          <button type="button" aria-pressed={!takeover} onClick={() => changeMode(false)}>
            <Eye size={16} aria-hidden="true" /> {t.view}
          </button>
          <button type="button" aria-pressed={takeover} onClick={() => changeMode(true)}>
            <MousePointer2 size={15} aria-hidden="true" /> {t.control}
          </button>
        </div>
        <div
          className="bot-computer-modes bot-computer-display-modes"
          role="group"
          aria-label={t.display}
        >
          <button
            type="button"
            aria-pressed={displayMode === 'fit'}
            onClick={() => setDisplayMode('fit')}
          >
            {t.fit}
          </button>
          <button
            type="button"
            aria-pressed={displayMode === 'fill'}
            onClick={() => setDisplayMode('fill')}
          >
            {t.fill}
          </button>
        </div>
      </footer>
    </main>
  );
}
