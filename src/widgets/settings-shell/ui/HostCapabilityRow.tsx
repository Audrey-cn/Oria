import { useEffect, useState, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';

interface Props {
  name: string;
  host: string;
  address: string;
  source: string;
  username?: string;
  sshPort?: number;
  zh: boolean;
  onGuide?: (prompt: string) => void;
  children: ReactNode;
}

export function HostCapabilityRow({
  name,
  host,
  address,
  source,
  username,
  sshPort,
  zh,
  onGuide,
  children,
}: Props) {
  const [open, setOpen] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [port, setPort] = useState('5901');
  const [copyError, setCopyError] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const valid = /^\d+$/.test(port) && Number(port) >= 1024 && Number(port) <= 65535;
  const command = `ssh -N -L 15901:127.0.0.1:${port} ${sshPort && sshPort !== 22 ? `-p ${sshPort} ` : ''}${host}`;
  const identity = `name: ${name}; SSH target: ${host}; address: ${address}; source: ${source}; user: ${username || '(SSH config)'}; SSH port: ${sshPort ?? '(SSH config/default)'}`;
  const guide = (prompt: string) => {
    if (onGuide) onGuide(prompt);
    else window.dispatchEvent(new CustomEvent('oria:start-task', { detail: { prompt } }));
  };
  return (
    <>
      <div className="host-capability-row">
        {children}
        <div className="host-capabilities">
          <span className="host-capability-badge">{zh ? 'SSH 执行' : 'SSH Exec'}</span>
          <button
            type="button"
            className="host-capability-badge host-capability-toggle"
            aria-expanded={open}
            aria-label={`${zh ? 'Bot 桌面' : 'Bot Desktop'}: ${name}`}
            onClick={() => setOpen(!open)}
          >
            {zh ? 'Bot 桌面' : 'Bot Desktop'}
            <ChevronDown size={13} aria-hidden="true" />
          </button>
        </div>
      </div>
      {open && (
        <div className="host-capability-panel">
          <button
            type="button"
            className="host-capability-action"
            onClick={() =>
              guide(
                zh
                  ? `请为以下指定主机配置 Bot Desktop：${identity}。复用现有 SSH 连接探测系统、Docker、Android Omarchy 和现有 X11/Wayland 桌面。Windows、macOS 或 Linux 优先考虑 Docker gnome-clean/omarchy；Android Omarchy 优先使用远端 127.0.0.1:5901 VNC。先说明方案，再安全配置并验证连接。`
                  : `Configure Bot Desktop for this specific host: ${identity}. Reuse the existing SSH connection to inspect the OS, Docker, Android Omarchy, and existing X11/Wayland desktops. Prefer Docker gnome-clean/omarchy on Windows, macOS or Linux, or remote 127.0.0.1:5901 VNC on Android Omarchy. Explain the plan, configure it safely, and verify the connection.`
              )
            }
          >
            {zh ? '让 Bot 自动配置桌面' : 'Configure Desktop with Agent'}
          </button>
          <button
            type="button"
            className="host-capability-advanced"
            aria-expanded={advanced}
            onClick={() => setAdvanced(!advanced)}
          >
            {zh ? '高级 · 手动 VNC 端口' : 'Advanced · Manual VNC Port'}
          </button>
          {advanced && (
            <div className="host-capability-manual">
              <label>
                {zh ? 'VNC 端口' : 'VNC port'}{' '}
                <input
                  type="number"
                  min="1024"
                  max="65535"
                  step="1"
                  value={port}
                  onChange={(event) => setPort(event.target.value)}
                  aria-invalid={!valid}
                />
              </label>
              {!valid && (
                <span role="alert">
                  {zh ? '请输入 1024–65535 的端口。' : 'Enter a port from 1024 to 65535.'}
                </span>
              )}
              {valid && <code>{command}</code>}
              <div className="host-capability-manual-actions">
                <button
                  type="button"
                  className="host-capability-advanced"
                  disabled={!valid}
                  onClick={() => {
                    void (async () => {
                      try {
                        await navigator.clipboard.writeText(command);
                        setCopyError(false);
                        setCopied(true);
                      } catch {
                        setCopied(false);
                        setCopyError(true);
                      }
                    })();
                  }}
                >
                  {copied
                    ? zh
                      ? '已复制'
                      : 'Copied'
                    : zh
                      ? '复制 SSH 隧道命令'
                      : 'Copy SSH tunnel command'}
                </button>
                <button
                  type="button"
                  className="host-capability-advanced"
                  disabled={!valid}
                  onClick={() =>
                    guide(
                      zh
                        ? `按手动端口 ${port} 接入 ${name} 的 VNC 桌面。主机信息：${identity}。复用现有 SSH 连接，远端 VNC 地址为 127.0.0.1:${port}。隧道命令：${command}`
                        : `Connect to ${name}'s VNC desktop using manual port ${port}. Host: ${identity}. Reuse the existing SSH connection to remote 127.0.0.1:${port}. Tunnel command: ${command}`
                    )
                  }
                >
                  {zh ? '让 Bot 接入手动端口' : 'Connect manual port with Agent'}
                </button>
              </div>
              {copyError && (
                <span role="alert">
                  {zh
                    ? '复制失败，请手动复制命令。'
                    : 'Copy failed. Please copy the command manually.'}
                </span>
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
}
