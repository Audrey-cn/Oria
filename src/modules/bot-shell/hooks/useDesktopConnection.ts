import { publishDesktopMode } from '../model/desktopMode';
import type RFB from '@novnc/novnc';
import type { CompanionScreenStatus } from '@electron/shared/companion-screen';
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { isCompanionScreenUrl } from '../model/companionScreenUrl';
import type { BotLanguage } from '../model/types';

export type Credentials = { username?: string; password?: string; remember?: boolean };
type SocketState = 'connecting' | 'connected' | 'disconnected' | 'failed';
export type DesktopConnectionProps = {
  session: Extract<CompanionScreenStatus, { state: 'connected' }>;
  onCredentialsRequired: (types: readonly string[], submit: (values: Credentials) => void) => void;
  language?: BotLanguage;
  onScreenError: (reason?: string) => void;
  onScreenConnected?: () => void;
  resizeSession?: boolean;
};
export type ScreenProps = DesktopConnectionProps & { credentials: RefObject<Credentials> };

export function vncLockoutHint(reason: string | undefined, language: BotLanguage) {
  if (!reason) return;
  if (/too many security failures/i.test(reason)) {
    return language === 'zh'
      ? '远端 VNC 因多次认证失败暂时锁定，请稍候 10 秒重试或重启远端 VNC 服务。'
      : 'The remote VNC server temporarily locked this connection after repeated authentication failures. Wait 10 seconds before retrying, or restart the remote VNC service.';
  }
  if (/authentication or authorization failure/i.test(reason)) {
    return language === 'zh'
      ? 'VNC 身份校验失败。若目标为 macOS，请在「系统设置 → 通用 → 共享 → 屏幕共享（或远程管理）→ ⓘ → 电脑设置」勾选「VNC 显示程序可以使用密码控制屏幕」并设置密码后重试。'
      : 'VNC authentication failed. On macOS, open System Settings → General → Sharing → Screen Sharing (or Remote Management) → ⓘ → Computer Settings, enable "VNC viewers may control screen with password", and retry.';
  }
  return;
}

function applyMode(rfb: RFB, host: HTMLElement, viewOnly: boolean, focusOnControl: boolean) {
  // noVNC ignores key-up packets once viewOnly is set. Blur first so the
  // focused canvas can release held keys while the connection accepts input.
  if (
    viewOnly &&
    host.contains(document.activeElement) &&
    document.activeElement instanceof HTMLElement
  ) {
    document.activeElement.blur();
  }
  rfb.viewOnly = viewOnly;
  rfb.focusOnClick = !viewOnly;
  if (!viewOnly && focusOnControl) rfb.focus();
}

// noVNC releases its keyboard on window blur, but also needs key-up events
// when focus moves from its canvas to another control within the same window.
function trackDesktopInput(host: HTMLElement) {
  const held = new Map<string, { target: HTMLElement; init: KeyboardEventInit }>();
  const down = (event: KeyboardEvent) => {
    if (event.code && event.target instanceof HTMLCanvasElement) {
      const { key, code, location } = event;
      held.set(code, { target: event.target, init: { key, code, location, bubbles: true } });
    }
  };
  const up = (event: KeyboardEvent) => {
    held.delete(event.code);
  };
  let drag: MouseEvent | null = null;
  const mouse = (event: MouseEvent) => {
    drag = event.buttons && event.target instanceof HTMLCanvasElement ? event : null;
  };
  const release = () => {
    for (const { target, init } of held.values()) {
      target.dispatchEvent(new KeyboardEvent('keyup', init));
    }
    held.clear();
    if (drag?.target instanceof HTMLCanvasElement) {
      drag.target.dispatchEvent(
        new MouseEvent('mouseup', {
          clientX: drag.clientX,
          clientY: drag.clientY,
          buttons: 0,
          bubbles: true,
        })
      );
    }
    drag = null;
  };
  host.addEventListener('keydown', down, true);
  host.addEventListener('keyup', up, true);
  host.addEventListener('blur', release, true);
  host.addEventListener('mousedown', mouse, true);
  host.addEventListener('mouseup', mouse, true);
  host.addEventListener('mousemove', mouse, true);
  window.addEventListener('blur', release);
  const stop = () => {
    release();
    host.removeEventListener('keydown', down, true);
    host.removeEventListener('keyup', up, true);
    host.removeEventListener('blur', release, true);
    host.removeEventListener('mousedown', mouse, true);
    host.removeEventListener('mouseup', mouse, true);
    host.removeEventListener('mousemove', mouse, true);
    window.removeEventListener('blur', release);
  };
  return { stop, release };
}

export function useDesktopConnection<T extends HTMLElement>(
  {
    session: { wsUrl },
    credentials,
    onCredentialsRequired,
    onScreenError,
    onScreenConnected,
    language = 'en',
    resizeSession = false,
  }: ScreenProps,
  viewOnly: boolean,
  attempt = 0,
  focusOnControl = false,
  externalTarget?: RefObject<T | null>
) {
  const internalTarget = useRef<T>(null);
  const target = externalTarget ?? internalTarget;
  const client = useRef<RFB | null>(null);
  const [connection, setConnection] = useState<SocketState>('connecting');
  const [errorReason, setErrorReason] = useState<string>();
  const handlers = useRef({ onCredentialsRequired, onScreenError, onScreenConnected, language });
  const input = useRef<ReturnType<typeof trackDesktopInput> | null>(null);
  const mode = useRef({ viewOnly, focusOnControl });
  const authenticated = useRef<RFB | null>(null);
  useLayoutEffect(() => {
    mode.current = { viewOnly, focusOnControl };
    if (client.current && target.current) {
      if (viewOnly) input.current?.release();
      applyMode(client.current, target.current, viewOnly, focusOnControl);
      if (authenticated.current === client.current)
        publishDesktopMode(wsUrl, client.current, viewOnly);
    }
  }, [viewOnly, focusOnControl, target, wsUrl]);
  useLayoutEffect(() => {
    handlers.current = { onCredentialsRequired, onScreenError, onScreenConnected, language };
  }, [onCredentialsRequired, onScreenError, onScreenConnected, language]);

  useEffect(() => {
    const host = target.current;
    if (!host) return;
    let disposed = false;
    let rfb: RFB | undefined;
    let challenge = 0;
    let timer: ReturnType<typeof setTimeout>;
    const label = (en: string, zh: string) => (handlers.current.language === 'zh' ? zh : en);
    const startHandshakeTimer = () => {
      clearTimeout(timer);
      timer = setTimeout(
        () => end('failed', label('VNC handshake timed out.', 'VNC 握手超时。')),
        20_000
      );
    };
    const connected = () => {
      clearTimeout(timer);
      if (!rfb || disposed) return;
      authenticated.current = rfb;
      publishDesktopMode(wsUrl, rfb, mode.current.viewOnly);
      setConnection('connected');
      handlers.current.onScreenConnected?.();
      if (!mode.current.viewOnly && document.activeElement === host) rfb?.focus();
    };
    const disconnected = (event: Event) => {
      const { clean, reason } =
        (event as CustomEvent<{ clean?: boolean; reason?: string }>).detail ?? {};
      end(
        clean === false ? 'failed' : 'disconnected',
        reason ||
          (clean === false
            ? label('VNC disconnected unexpectedly.', 'VNC 连接意外断开。')
            : label('The VNC server closed the connection.', 'VNC 服务端已关闭连接。'))
      );
    };
    const failed = (event: Event) => {
      const reason = (event as CustomEvent<{ reason?: string }>).detail?.reason;
      const summary =
        event.type === 'serververification'
          ? label('VNC server verification is required.', '需要验证 VNC 服务端身份。')
          : label('VNC authentication failed.', 'VNC 身份验证失败。');
      end('failed', reason ? summary + ' ' + reason : summary);
    };
    const needsCredentials = (event: Event) => {
      const types = (event as CustomEvent<{ types: string[] }>).detail?.types;
      if (!types?.length || !types.every((type) => type === 'username' || type === 'password')) {
        end('failed', label('Unsupported VNC credentials.', '不支持此 VNC 凭据类型。'));
        return;
      }
      const pending = ++challenge;
      clearTimeout(timer);
      handlers.current.onCredentialsRequired(types, (values) => {
        if (disposed || !rfb || pending !== challenge) return;
        challenge += 1;
        credentials.current = { ...credentials.current, ...values };
        startHandshakeTimer();
        const rfbCredentials: { username?: string; password?: string } = {};
        if (credentials.current.username !== undefined)
          rfbCredentials.username = credentials.current.username;
        if (credentials.current.password !== undefined)
          rfbCredentials.password = credentials.current.password;
        rfb.sendCredentials(rfbCredentials);
      });
    };
    function release() {
      clearTimeout(timer);
      if (!rfb) return;
      publishDesktopMode(wsUrl, rfb, undefined);
      authenticated.current = null;
      input.current?.stop();
      input.current = null;
      client.current = null;
      rfb.removeEventListener('connect', connected);
      rfb.removeEventListener('disconnect', disconnected);
      rfb.removeEventListener('securityfailure', failed);
      rfb.removeEventListener('credentialsrequired', needsCredentials);
      rfb.removeEventListener('serververification', failed);
      rfb.disconnect();
      rfb = undefined;
    }
    function end(state: 'failed' | 'disconnected', reason: string) {
      const hint = vncLockoutHint(reason, handlers.current.language);
      const message = hint ?? reason;
      credentials.current = {};
      release();
      setErrorReason(message);
      setConnection(hint ? 'failed' : state);
      handlers.current.onScreenError(message);
    }

    if (!isCompanionScreenUrl(wsUrl)) {
      end('failed', label('Invalid desktop connection address.', '桌面连接地址无效。'));
      return;
    }
    setErrorReason(undefined);
    setConnection('connecting');
    async function connect(element: T) {
      try {
        const { default: RFBClient } = await import('@novnc/novnc');
        if (disposed) return;
        const initialRfbCredentials: { username?: string; password?: string } = {};
        if (credentials.current.username !== undefined)
          initialRfbCredentials.username = credentials.current.username;
        if (credentials.current.password !== undefined)
          initialRfbCredentials.password = credentials.current.password;
        rfb = new RFBClient(element, wsUrl, { credentials: initialRfbCredentials });
        client.current = rfb;
        input.current = trackDesktopInput(element);
        applyMode(rfb, element, mode.current.viewOnly, mode.current.focusOnControl);
        rfb.scaleViewport = true;
        rfb.resizeSession = Boolean(resizeSession);
        rfb.addEventListener('connect', connected);
        rfb.addEventListener('disconnect', disconnected);
        rfb.addEventListener('securityfailure', failed);
        rfb.addEventListener('credentialsrequired', needsCredentials);
        rfb.addEventListener('serververification', failed);
        startHandshakeTimer();
      } catch (error) {
        if (!disposed)
          end(
            'failed',
            (error instanceof Error && error.message) ||
              label('Could not start the VNC client.', '无法启动 VNC 客户端。')
          );
      }
    }
    void connect(host);
    return () => {
      disposed = true;
      release();
    };
  }, [wsUrl, credentials, attempt, resizeSession, target]);
  return { target, client, connection, errorReason };
}
